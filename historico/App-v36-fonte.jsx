import { useState, useMemo, useRef, useEffect, useCallback } from "react";
import Papa from "papaparse";
import * as XLSX from "xlsx";
import { createPortal } from "react-dom";
import { LineChart, Line, XAxis, YAxis, Tooltip, Legend, ReferenceLine, ResponsiveContainer } from "recharts";

/* ============================================================
   PERSISTÊNCIA — v30: NUVEM COMPARTILHADA
   Até o v29 tudo ficava só no localStorage do navegador, então cada
   aparelho tinha a sua cópia (foi por isso que o grupo MIX criado no PC
   não existia no tablet). Agora o que você lança vai para a função
   /.netlify/functions/dados (Netlify Blobs) e todos os aparelhos leem e
   gravam no mesmo lugar. A interface window.storage continua igual, então
   nenhuma chamada do app mudou.

   Regras de segurança dos dados:
   - O localStorage continua como cópia local (espelho). Nada é apagado
     dele na primeira conexão; antes de qualquer coisa é feita uma cópia
     integral em "ovr3bkp:antes-nuvem".
   - Primeira conexão de cada aparelho (migração): chave que a nuvem não
     tem sobe como está; listas (itens, grupos, benchmarks, quadros) são
     SOMADAS por id; valor único que já existe diferente na nuvem fica o
     da nuvem e é listado no painel ☁, com botão para usar o deste aparelho.
   - Toda gravação é condicional (etag). Se outro aparelho mudou antes, a
     nuvem devolve a versão atual e as duas são combinadas (3 vias), para
     um aparelho desatualizado não apagar o que o outro lançou.
   - Sem internet: a alteração fica guardada no aparelho e sobe depois.
   - Ficam só no aparelho: cache de preços (ovr3:g:), ordem de colunas e
     quais nós do RESULTADOS estão abertos.
   ============================================================ */
const NUVEM_URL = "/.netlify/functions/dados";
const NUVEM_SO_AQUI = [/^ovr3:g:/, /^ovr3:acomp_abertos$/, /^ovr3:colOrder$/];
export const nuvemSincroniza = (k) =>
  typeof k === "string" && k.startsWith("ovr3:") && !NUVEM_SO_AQUI.some((r) => r.test(k));
const LS_ETAGS = "ovr3sync:etags";
const LS_PEND = "ovr3sync:pend";
const LS_MIGRADO = "ovr3sync:migrado";
const LS_CONFLITOS = "ovr3sync:conflitos";
const LS_ULTIMA = "ovr3sync:ultima";
export const LS_BACKUP = "ovr3bkp:antes-nuvem";

const NUVEM_LISTAS = new Set(["ovr3:acomp_itens", "ovr3:acomp_grupos", "ovr3:bmidx", "ovr3:mm_quadros"]);
/* v35 — "ovr3:ocultos" (séries escondidas no COMPARAR / MÊS A MÊS) é conjunto:
   esconder num aparelho e mostrar outra no outro combinam sem um apagar o
   outro. "ovr3:config" é mapa: cada campo (taxa, termômetro, janela...) se
   combina sozinho, então mudar a taxa no PC não desfaz o termômetro do tablet. */
const NUVEM_CONJUNTOS = new Set(["ovr3:marcados", "ovr3:excluidos", "ovr3:estr_operar", "ovr3:ocultos"]);
const NUVEM_MAPAS = new Set(["ovr3:lotes", "ovr3:tipos_ir", "ovr3:ir_ajustes", "ovr3:config"]);
export function tipoChaveNuvem(k) {
  if (NUVEM_LISTAS.has(k)) return "lista";
  if (NUVEM_CONJUNTOS.has(k)) return "conjunto";
  if (NUVEM_MAPAS.has(k)) return "mapa";
  return "valor";
}
export const NUVEM_ROTULOS = {
  "ovr3:cesta_padrao": "cesta padrão (RESULTADOS)",
  "ovr3:tipos_ir": "tipo fiscal dos papéis (relatório de IR)",
  "ovr3:ir_ajustes": "ajustes do relatório de IR (custos, IRRF, prejuízo anterior)",
  "ovr3:carteira": "carteira (mês a mês / comparar)",
  "ovr3:vol_min": "piso de liquidez",
  "ovr3:encadear": "encadear tickers",
  "ovr3:config": "configurações (taxa, termômetro, papéis por estratégia, janela)",
  "ovr3:ocultos": "estratégias escondidas no COMPARAR e no MÊS A MÊS",
};
export const rotuloChaveNuvem = (k) =>
  NUVEM_ROTULOS[k] || (k.startsWith("ovr3:bm:") ? "série de benchmark importado" : k.replace(/^ovr3:/, ""));

const normEtag = (e) => String(e ?? "").replace(/^W\//, "").replace(/"/g, "");
const iguaisJSON = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function lerJSONTexto(s) {
  if (s == null) return null;
  try { return JSON.parse(s); } catch (e) { return undefined; }
}

/* Combinação em 3 vias. base = o que este aparelho conhecia; local = o que
   ele quer gravar agora; nuvem = o que está lá. Devolve o texto final. */
export function mesclarNuvem(chave, baseStr, localStr, nuvemStr) {
  if (localStr === nuvemStr) return nuvemStr;
  if (baseStr === nuvemStr) return localStr;      // só este aparelho mudou
  if (baseStr === localStr) return nuvemStr;      // só a nuvem mudou
  if (nuvemStr == null) return localStr;
  if (localStr == null) return nuvemStr;
  const tipo = tipoChaveNuvem(chave);
  const B = lerJSONTexto(baseStr), L = lerJSONTexto(localStr), C = lerJSONTexto(nuvemStr);

  if (tipo === "lista" && Array.isArray(L) && Array.isArray(C)) {
    const temId = (x) => x && typeof x === "object" && x.id != null;
    const mB = new Map((Array.isArray(B) ? B : []).filter(temId).map((x) => [x.id, x]));
    const mL = new Map(L.filter(temId).map((x) => [x.id, x]));
    const saida = [];
    const vistos = new Set();
    for (const c of C) {
      if (!temId(c)) { saida.push(c); continue; }
      vistos.add(c.id);
      const l = mL.get(c.id), b = mB.get(c.id);
      if (l === undefined) {
        if (b !== undefined && iguaisJSON(b, c)) continue;   // apagado aqui, intocado lá
        saida.push(c);                                         // novo ou mudado lá
      } else if (b !== undefined && iguaisJSON(l, b)) {
        saida.push(c);                                         // aqui não mudou
      } else {
        saida.push(l);                                         // mudou aqui
      }
    }
    for (const l of L) {
      if (!temId(l) || vistos.has(l.id)) continue;
      const b = mB.get(l.id);
      if (b !== undefined && iguaisJSON(b, l)) continue;       // apagado lá, intocado aqui
      saida.push(l);                                           // novo aqui
    }
    return JSON.stringify(saida);
  }

  if (tipo === "conjunto" && Array.isArray(L) && Array.isArray(C)) {
    const sB = new Set(Array.isArray(B) ? B : []);
    const sL = new Set(L), sC = new Set(C);
    const saida = C.filter((x) => sL.has(x) || !sB.has(x));
    for (const x of L) if (!sC.has(x) && !sB.has(x)) saida.push(x);
    return JSON.stringify(saida);
  }

  if (tipo === "mapa" && L && C && typeof L === "object" && typeof C === "object") {
    const oB = B && typeof B === "object" ? B : {};
    const saida = {};
    for (const k of new Set([...Object.keys(C), ...Object.keys(L)])) {
      const inL = k in L, inC = k in C, inB = k in oB;
      if (inL && inC) saida[k] = inB && iguaisJSON(L[k], oB[k]) ? C[k] : L[k];
      else if (inC) { if (!(inB && iguaisJSON(C[k], oB[k]))) saida[k] = C[k]; }
      else if (!(inB && iguaisJSON(L[k], oB[k]))) saida[k] = L[k];
    }
    return JSON.stringify(saida);
  }

  return localStr;   // valor único: vale a última gravação
}

export function criarNuvem({
  fetchFn = (...a) => fetch(...a),
  ls = (typeof localStorage !== "undefined" ? localStorage : null),
  url = NUVEM_URL,
  tempoInicial = 20000,
  agora = () => new Date(),
} = {}) {
  const lerJ = (k, pad) => { try { const v = ls.getItem(k); return v == null ? pad : JSON.parse(v); } catch (e) { return pad; } };
  const gravarJ = (k, v) => { try { ls.setItem(k, JSON.stringify(v)); } catch (e) { /* cota cheia */ } };
  const lsSet = (k, v) => { try { ls.setItem(k, v); } catch (e) { /* cota cheia */ } };
  const chavesLocais = () => {
    const out = [];
    for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (nuvemSincroniza(k)) out.push(k); }
    return out;
  };

  let etags = lerJ(LS_ETAGS, {});
  let pend = lerJ(LS_PEND, {});          // chave -> { valor: texto|null, base: texto|null }
  const emVoo = {};
  const visao = {};                      // o que o app desta página conhece de cada chave
  const ouvintes = new Set();
  const st = {
    fase: "iniciando",                   // iniciando | ok | enviando | offline
    erro: null,
    ultima: ls.getItem(LS_ULTIMA),
    alteradoFora: false,                 // outro aparelho gravou depois que esta página abriu
    recarregar: false,                   // uma gravação daqui foi combinada com a de outro aparelho
    conflitos: lerJ(LS_CONFLITOS, []),
    migrado: ls.getItem(LS_MIGRADO) === "1",
  };
  const estado = () => ({ ...st, pendentes: Object.keys(pend).length });
  const avisar = () => { const s = estado(); ouvintes.forEach((f) => { try { f(s); } catch (e) {} }); };
  const salvar = () => { gravarJ(LS_ETAGS, etags); gravarJ(LS_PEND, pend); };
  const marcarOk = () => { st.ultima = agora().toISOString(); lsSet(LS_ULTIMA, st.ultima); st.erro = null; };

  async function req(metodo, corpo, qs = "", ms = 15000) {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const t = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
    try {
      const r = await fetchFn(url + qs, {
        method: metodo,
        headers: corpo ? { "Content-Type": "application/json" } : undefined,
        body: corpo ? JSON.stringify(corpo) : undefined,
        cache: "no-store",
        signal: ctrl ? ctrl.signal : undefined,
      });
      const j = await r.json().catch(() => ({}));
      return { status: r.status, j };
    } finally { if (t) clearTimeout(t); }
  }

  async function enviarUm(k) {
    const op = pend[k];
    if (!op) return;
    emVoo[k] = op;
    op.enviado = op.valor;
    let base = op.base, valor = op.valor, feito = false;
    try {
      for (let t = 0; t < 5 && !feito; t++) {
        const r = valor === null
          ? await req("DELETE", null, `?chave=${encodeURIComponent(k)}`)
          : await req("PUT", { chave: k, valor, etag: etags[k] ?? null });
        if (r.status === 200) {
          if (valor === null) delete etags[k]; else etags[k] = r.j.etag;
          feito = true;
        } else if (r.status === 409) {
          const atual = r.j.atual || null;
          const nuv = atual ? atual.valor : null;
          if (atual) etags[k] = atual.etag; else delete etags[k];
          const m = mesclarNuvem(k, base, valor, nuv);
          if (m !== op.enviado) st.recarregar = true;
          if (m === nuv) { valor = nuv; feito = true; }
          else { base = nuv; valor = m; }
        } else {
          throw new Error(r.j?.erro || `HTTP ${r.status}`);
        }
      }
      if (!feito) throw new Error("conflito repetido na gravação");
      const substituida = pend[k] && pend[k] !== op;
      if (!substituida && valor !== op.enviado) {      // o espelho passa a ter a versão combinada
        if (valor === null) ls.removeItem(k); else lsSet(k, valor);
      }
      if (pend[k] === op) delete pend[k];
      else if (pend[k]) pend[k].base = op.enviado;
    } finally {
      delete emVoo[k];
      delete op.enviado;
      salvar();
    }
  }

  let rodando = null;
  let timerRet = null;
  function programarRetentativa() {
    if (timerRet) return;
    timerRet = setTimeout(() => { timerRet = null; descarregar(); }, 30000);
  }
  function descarregar() {
    if (rodando) return rodando;
    const p = (async () => {
      await null;   // garante que `rodando` já está atribuído antes do corpo rodar
      let ok = true;
      try {
        for (;;) {
          const ks = Object.keys(pend).filter((k) => pend[k] !== emVoo[k]);
          if (!ks.length) break;
          st.fase = "enviando"; avisar();
          for (const k of ks) await enviarUm(k);
        }
        marcarOk();
        if (st.fase !== "iniciando") st.fase = "ok";
      } catch (e) {
        ok = false;
        st.erro = e?.name === "AbortError" ? "sem resposta da nuvem" : (e?.message || "falha de rede");
        if (st.fase !== "iniciando") st.fase = "offline";
        programarRetentativa();
      } finally {
        if (rodando === p) rodando = null;
        avisar();
      }
      return ok;
    })();
    rodando = p;
    return p;
  }

  function aplicarRemoto(remoto) {
    for (const [k, r] of Object.entries(remoto)) {
      if (!nuvemSincroniza(k) || pend[k]) continue;
      lsSet(k, r.valor);
      etags[k] = r.etag;
    }
    if (st.migrado) {
      for (const k of chavesLocais()) {
        if (!(k in remoto) && !pend[k]) { ls.removeItem(k); delete etags[k]; }
      }
      for (const k of Object.keys(etags)) if (!(k in remoto) && !pend[k]) delete etags[k];
    }
    salvar();
  }

  function registrarVisao() {
    for (const k of chavesLocais()) visao[k] = ls.getItem(k);
  }

  async function sincronizarInicio() {
    /* 1) cópia integral antes de tocar em qualquer coisa */
    if (!st.migrado && ls.getItem(LS_BACKUP) == null) {
      const dados = {};
      for (const k of chavesLocais()) dados[k] = ls.getItem(k);
      gravarJ(LS_BACKUP, { em: agora().toISOString(), dados });
    }
    /* 2) o que está na nuvem */
    const r = await req("GET", null, "", 12000);
    if (r.status !== 200 || !r.j || typeof r.j.dados !== "object") throw new Error(r.j?.erro || `HTTP ${r.status}`);
    let remoto = r.j.dados;

    /* 3) primeira conexão deste aparelho: sobe o que é dele sem apagar nada */
    if (!st.migrado) {
      const conflitos = new Set(st.conflitos);
      for (const k of chavesLocais()) {
        if (pend[k]) continue;
        const loc = ls.getItem(k);
        const rem = remoto[k];
        if (!rem) { pend[k] = { valor: loc, base: null }; continue; }
        if (rem.valor === loc) continue;
        etags[k] = rem.etag;
        if (tipoChaveNuvem(k) === "valor") { conflitos.add(k); continue; }
        const m = mesclarNuvem(k, null, loc, rem.valor);
        if (m !== rem.valor) pend[k] = { valor: m, base: rem.valor };
      }
      st.conflitos = Array.from(conflitos);
      gravarJ(LS_CONFLITOS, st.conflitos);
      salvar();
    }

    /* 4) sobe pendências (migração ou alterações feitas sem internet) */
    const subiu = await descarregar();
    if (subiu && !st.migrado) {
      st.migrado = true;
      lsSet(LS_MIGRADO, "1");
    }

    /* 5) relê e deixa o espelho local igual à nuvem */
    const r2 = await req("GET", null, "", 12000);
    if (r2.status === 200 && r2.j && typeof r2.j.dados === "object") remoto = r2.j.dados;
    aplicarRemoto(remoto);
    marcarOk();
    st.fase = Object.keys(pend).length ? "offline" : "ok";
  }

  let pronto = null;
  function iniciar() {
    if (pronto) return pronto;
    let liberado = false;
    pronto = new Promise((resolve) => {
      const liberar = () => { if (liberado) return; liberado = true; registrarVisao(); avisar(); resolve(); };
      const timer = setTimeout(() => {
        /* nuvem lenta: o app abre com a cópia local e a sincronização segue */
        st.fase = "offline"; st.erro = "nuvem demorando a responder";
        liberar();
      }, tempoInicial);
      sincronizarInicio()
        .catch((e) => {
          st.fase = "offline";
          st.erro = e?.name === "AbortError" ? "sem resposta da nuvem" : (e?.message || "falha de rede");
          programarRetentativa();
        })
        .finally(() => {
          clearTimeout(timer);
          if (liberado) {
            /* abriu antes de terminar: se o espelho mudou, pede recarga */
            for (const k of chavesLocais()) if (visao[k] !== ls.getItem(k)) st.recarregar = true;
            avisar();
          }
          liberar();
        });
    });
    return pronto;
  }

  function gravar(k, v) {
    const texto = v === null ? null : String(v);
    if (texto === null) ls.removeItem(k); else lsSet(k, texto);
    if (!pend[k] && visao[k] === texto) return;
    const voo = emVoo[k];
    const atual = pend[k];
    if (atual && atual !== voo) atual.valor = texto;
    else pend[k] = { valor: texto, base: voo ? voo.base : (visao[k] ?? null) };
    visao[k] = texto;
    salvar();
    avisar();
    if (st.fase !== "iniciando") descarregar();
  }

  async function verificar() {
    if (Object.keys(pend).length) { descarregar(); return; }
    try {
      const r = await req("GET", null, "?meta=1", 10000);
      if (r.status !== 200 || !r.j?.meta) throw new Error(`HTTP ${r.status}`);
      const meta = r.j.meta;
      let mudou = false;
      for (const [k, e] of Object.entries(meta)) {
        if (!nuvemSincroniza(k) || pend[k] || emVoo[k]) continue;
        if (normEtag(etags[k]) !== normEtag(e)) mudou = true;
      }
      for (const k of Object.keys(etags)) if (!(k in meta) && !pend[k] && !emVoo[k]) mudou = true;
      if (mudou) st.alteradoFora = true;
      if (st.fase === "offline") st.fase = "ok";
      marcarOk();
    } catch (e) {
      st.fase = "offline";
      st.erro = e?.name === "AbortError" ? "sem resposta da nuvem" : (e?.message || "falha de rede");
    }
    avisar();
  }

  /* força valores deste aparelho (conflitos da migração ou arquivo de backup) */
  async function forcar(mapa) {
    for (const [k, v] of Object.entries(mapa)) {
      if (!nuvemSincroniza(k) || v == null) continue;
      const atual = ls.getItem(k);
      if (atual === v) continue;
      lsSet(k, v);
      pend[k] = { valor: String(v), base: atual };   // base = nuvem -> o valor daqui vence
      visao[k] = String(v);
    }
    salvar();
    return descarregar();
  }

  async function usarDesteAparelho() {
    const bkp = lerJ(LS_BACKUP, null);
    const mapa = {};
    for (const k of st.conflitos) if (bkp?.dados?.[k] != null) mapa[k] = bkp.dados[k];
    const ok = await forcar(mapa);
    if (ok) { st.conflitos = []; gravarJ(LS_CONFLITOS, []); }
    avisar();
    return ok;
  }
  function descartarConflitos() {
    st.conflitos = []; gravarJ(LS_CONFLITOS, []); avisar();
  }

  function montarBackup() {
    const dados = {};
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i);
      if (k && k.startsWith("ovr3:") && !k.startsWith("ovr3:g:")) dados[k] = ls.getItem(k);
    }
    return { app: "leilao-overnight", versao: 30, em: agora().toISOString(), dados, antesDaNuvem: lerJ(LS_BACKUP, null) };
  }

  async function restaurar(obj) {
    const dados = obj?.dados;
    if (!dados || typeof dados !== "object") throw new Error("arquivo sem o campo \"dados\"");
    const ok = await forcar(dados);
    for (const [k, v] of Object.entries(dados)) if (!nuvemSincroniza(k) && k.startsWith("ovr3:") && !k.startsWith("ovr3:g:")) lsSet(k, v);
    return ok;
  }

  return {
    iniciar, gravar, verificar, descarregar, estado, usarDesteAparelho, descartarConflitos,
    montarBackup, restaurar,
    assinar(f) { ouvintes.add(f); f(estado()); return () => ouvintes.delete(f); },
    _interno: { pend: () => pend, etags: () => etags, visao },
  };
}

if (typeof window !== "undefined" && !window.storage) {
  const nuvem = criarNuvem();
  window.__nuvem = nuvem;
  const pronto = nuvem.iniciar();
  const precisa = (k) => nuvemSincroniza(k);
  window.storage = {
    async get(key) {
      if (precisa(key)) await pronto;
      const v = localStorage.getItem(key);
      if (v === null) throw new Error("chave ausente");
      return { key, value: v };
    },
    async set(key, value) {
      if (precisa(key)) { await pronto; nuvem.gravar(key, String(value)); }
      else localStorage.setItem(key, String(value));
      return { key, value };
    },
    async delete(key) {
      if (precisa(key)) { await pronto; nuvem.gravar(key, null); }
      else localStorage.removeItem(key);
      return { key, deleted: true };
    },
    async list(prefix = "") {
      if (!prefix.startsWith("ovr3:g:")) await pronto;
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefix)) keys.push(k);
      }
      return { keys, prefix };
    },
  };
  /* checa mudança de outro aparelho ao voltar para a aba e a cada 3 min */
  const checar = () => { if (document.visibilityState === "visible") nuvem.verificar(); };
  pronto.then(() => {
    document.addEventListener("visibilitychange", checar);
    window.addEventListener("online", () => nuvem.descarregar());
    setInterval(checar, 180000);
  });
}

/* ---------- fontes de dados ---------- */
/* A base é lida direto do GitHub, não do Netlify. Assim o commit diário da
   coleta não precisa republicar o site — economiza créditos do Netlify e tira
   os 12 MB da banda dele. Os caminhos locais ficam como reserva. */
const GH_USUARIO = "thcruz92-eng";
const GH_REPO = "leilao-overnight";
const GH_BRANCH = "main";
const URL_BASE_GITHUB =
  `https://raw.githubusercontent.com/${GH_USUARIO}/${GH_REPO}/${GH_BRANCH}/public/base_b3.json`;
const URL_BASE_CANDIDATOS = [URL_BASE_GITHUB, "/base_b3.json", "/public/base_b3.json"];
const URL_BASE = URL_BASE_CANDIDATOS[0];
const URL_COTACAO = "/.netlify/functions/cotacao";   // cotação ao vivo (Yahoo via Netlify)
const LOTE_COTACAO = 100;

/* data do pregão (meia-noite UTC do dia-calendário de Brasília) */
export function tsPregao(d) {
  const [y, m, dd] = d.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" })
    .split("-").map(Number);
  return Date.UTC(y, m - 1, dd);
}

/* Base histórica oficial -> mesmo formato do merge já existente */
export async function fetchBaseRemota() {
  let r = null, ultimoErro = null;
  for (const caminho of URL_BASE_CANDIDATOS) {
    try {
      const tentativa = await fetch(caminho, { cache: "no-cache" });
      if (tentativa.ok) { r = tentativa; break; }
      ultimoErro = `HTTP ${tentativa.status}`;
    } catch (e) { ultimoErro = e.message; }
  }
  if (!r) throw new Error(`${ultimoErro} ao buscar a base`);
  const json = await r.json();
  const campos = json.campos || ["iso", "abertura", "maxima", "minima", "fechamento", "volume", "quantidade"];
  const ix = Object.fromEntries(campos.map((c, i) => [c, i]));
  const incoming = new Map();
  for (const [ativo, linhas] of Object.entries(json.dados || {})) {
    const m = new Map();
    for (const l of linhas) {
      const [y, mo, d] = String(l[ix.iso]).split("-").map(Number);
      m.set(Date.UTC(y, mo - 1, d), {
        abertura: l[ix.abertura], maxima: l[ix.maxima], minima: l[ix.minima],
        fech: l[ix.fechamento], vol: l[ix.volume], qtd: l[ix.quantidade] ?? null,
      });
    }
    incoming.set(ativo, m);
  }
  return {
    incoming,
    meta: {
      geradoEm: json.gerado_em || null,
      ultimoPregao: json.ultimo_pregao || null,
      ativos: json.total_ativos ?? incoming.size,
      registros: json.total_registros ?? null,
    },
  };
}

/* Retrato do pregão em andamento, no instante da chamada */
export async function fetchCotacoesAoVivo(tickers) {
  const incoming = new Map();
  let estado = null, consultadoEm = null, ausentes = [], falhas = [];
  for (let i = 0; i < tickers.length; i += LOTE_COTACAO) {
    const lote = tickers.slice(i, i + LOTE_COTACAO);
    const r = await fetch(`${URL_COTACAO}?tickers=${lote.join(",")}`);
    if (!r.ok) throw new Error(`HTTP ${r.status} na cotação ao vivo`);
    const json = await r.json();
    consultadoEm = json.consultadoEm || consultadoEm;
    ausentes = ausentes.concat(json.ausentes || []);
    falhas = falhas.concat(json.falhas || []);
    for (const [ativo, q] of Object.entries(json.dados || {})) {
      if (!(q.fechamento > 0)) continue;
      estado = estado || q.estadoMercado || null;
      const ts = tsPregao(q.atualizadoEm ? new Date(q.atualizadoEm) : new Date());
      const m = new Map();
      m.set(ts, {
        abertura: q.abertura ?? q.fechamento,
        maxima: q.maxima ?? q.fechamento,
        minima: q.minima ?? q.fechamento,
        fech: q.fechamento,
        vol: q.volume ?? 0,
        qtd: q.quantidade ?? null,
      });
      incoming.set(ativo, m);
    }
  }
  return { incoming, estado, consultadoEm, ausentes, falhas };
}

/* ============================================================
   LEILÃO OVERNIGHT v3
   - Base ACUMULADA e persistente (salva neste navegador via window.storage)
   - Merge de novos CSVs: datas novas são acrescentadas; datas iguais são
     mantidas (ou revisadas se o CSV novo trouxer valores diferentes)
   - Aba "Ativos" para navegar no histórico de cada papel
   - Botão "Baixar consolidado": todas as colunas, ordenado por ativo A→Z
     e, dentro de cada ativo, da data mais nova para a mais antiga
   - Ranking com janelas flexíveis + alocação (0,1% do volume, alvo R$ 2M)
   ============================================================ */

const T = {
  bg: "#0E1116",
  panel: "#161B22",
  panelSoft: "#1C232C",
  line: "#28313D",
  text: "#E8E4DA",
  dim: "#8B94A1",
  faint: "#5C6672",
  up: "#3FBF8F",
  down: "#E06055",
  amber: "#F0B347",
  amberSoft: "rgba(240,179,71,0.12)",
  mono: "ui-monospace, 'SF Mono', 'Cascadia Mono', Menlo, Consolas, monospace",
  sans: "'Segoe UI', system-ui, -apple-system, sans-serif",
};

const DOW = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

const fmtBRL = (v, dec = 0) =>
  v.toLocaleString("pt-BR", { minimumFractionDigits: dec, maximumFractionDigits: dec });
const fmtPct = (v, dec = 2) =>
  (v * 100).toLocaleString("pt-BR", { minimumFractionDigits: dec, maximumFractionDigits: dec }) + "%";
const fmtDate = (ts) => new Date(ts).toLocaleDateString("pt-BR", { timeZone: "UTC" });
const numBR = (v, dec = 2) => v.toFixed(dec).replace(".", ",");

/* ---------- parsing ---------- */
function parseMoney(s) {
  if (s == null) return NaN;
  const clean = String(s).replace(/R\$/g, "").trim().replace(/\./g, "").replace(",", ".");
  const v = parseFloat(clean);
  return isNaN(v) ? NaN : v;
}
function parseDateBR(s) {
  if (!s) return null;
  const m = String(s).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  return Date.UTC(+m[3], +m[2] - 1, +m[1]);
}

/* Converte linhas de CSV (7 ou 8 colunas) em Map ticker -> Map ts -> registro.
   No formato de 8 colunas, detecta por ticker qual coluna é o volume financeiro
   (financeiro ÷ quantidade ≈ preço de fechamento). */
export function parseRowsToIncoming(rows) {
  const raw = new Map();
  let bad = 0;
  for (const r of rows) {
    if (!r || r.length < 7) { bad++; continue; }
    const ativo = String(r[0] || "").replace(/[\x00-\x1f]/g, "").trim().toUpperCase();
    // aceita tickers de 4 a 10 caracteres: cobre IBOV (4) e papéis como PETR4, BPAC11
    if (!ativo || !/^[A-Z0-9$^.]{4,10}$/.test(ativo) || ativo.startsWith("ATIVO")) { bad++; continue; }
    const ts = parseDateBR(r[1]);
    if (ts == null) { bad++; continue; }
    const abertura = parseMoney(r[2]);
    const maxima = parseMoney(r[3]);
    const minima = parseMoney(r[4]);
    const fech = parseMoney(r[5]);
    const c6 = parseMoney(r[6]);
    const c7 = r.length >= 8 ? parseMoney(r[7]) : NaN;
    if (![abertura, maxima, minima, fech, c6].every(Number.isFinite)) { bad++; continue; }
    if (!raw.has(ativo)) raw.set(ativo, new Map());
    if (!raw.get(ativo).has(ts)) raw.get(ativo).set(ts, { abertura, maxima, minima, fech, c6, c7 });
  }
  // decidir coluna do volume financeiro por ticker
  const incoming = new Map();
  for (const [ativo, m] of raw) {
    const arr = Array.from(m.values());
    const with8 = arr.filter((r) => Number.isFinite(r.c7) && r.c7 > 0 && r.c6 > 0);
    let volCol = "c6";
    if (with8.length >= Math.max(3, arr.length * 0.5)) {
      const err = (num, den) => {
        const errs = with8.slice(0, 60).map((r) => Math.abs(r[num] / r[den] - r.fech) / r.fech);
        errs.sort((a, b) => a - b);
        return errs[Math.floor(errs.length / 2)];
      };
      volCol = err("c6", "c7") <= err("c7", "c6") ? "c6" : "c7";
    }
    const out = new Map();
    for (const [ts, r] of m) {
      const vol = volCol === "c6" ? r.c6 : (Number.isFinite(r.c7) ? r.c7 : r.c6);
      const qtd = volCol === "c6" ? (Number.isFinite(r.c7) ? r.c7 : null) : r.c6;
      out.set(ts, { abertura: r.abertura, maxima: r.maxima, minima: r.minima, fech: r.fech, vol, qtd });
    }
    incoming.set(ativo, out);
  }
  return { incoming, bad };
}

/* Merge: datas novas entram; datas existentes são revisadas se o novo CSV
   trouxer valores diferentes. Nada é apagado. */
export function mergeIntoStore(store, incoming, opts = {}) {
  /* somenteTs: quando presente, o merge SÓ aceita esse carimbo de data.
     Usado na cotação ao vivo — o Yahoo às vezes devolve o pregão anterior
     para papel que ainda não negociou hoje, e sem essa trava ele
     sobrescreveria silenciosamente um registro bom do COTAHIST. */
  const { somenteTs = null } = opts;
  let added = 0, revised = 0, kept = 0, recusados = 0;
  const recusadosPor = new Map();
  const changed = new Set();
  const same = (a, b) =>
    a.abertura === b.abertura && a.maxima === b.maxima && a.minima === b.minima &&
    a.fech === b.fech && a.vol === b.vol && (a.qtd ?? null) === (b.qtd ?? null);
  for (const [ativo, m] of incoming) {
    if (!store.has(ativo)) store.set(ativo, new Map());
    const dst = store.get(ativo);
    for (const [ts, row] of m) {
      if (somenteTs != null && ts !== somenteTs) {
        recusados++;
        recusadosPor.set(ativo, ts);
        continue;
      }
      const old = dst.get(ts);
      if (!old) { dst.set(ts, row); added++; changed.add(ativo); }
      else if (!same(old, row)) { dst.set(ts, row); revised++; changed.add(ativo); }
      else kept++;
    }
  }
  return { added, revised, kept, changed, recusados, recusadosPor };
}

/* ============================================================
   v18 — EVENTO SOCIETÁRIO: UM FILTRO SÓ, NA ENTRADA DA BASE

   O COTAHIST traz o preço como foi negociado. Ele NÃO ajusta split,
   grupamento, bonificação nem cisão. MGLU3 grupou 1:10 em 27/05/2024:
   fechou a 1,32 na sexta e abriu a 12,83 na segunda, com a quantidade
   negociada caindo de 255,5 milhões para 28,0 milhões e o volume
   financeiro parado em R$ 350 MM. O gap mecânico de +872% entrou na aba
   RESULTADOS como se fosse lucro: um único dia valendo +357,87% numa
   carteira, acumulado saltando de 48% para 578% de uma sexta para uma
   segunda, e a curva dos outros 917 pregões achatada contra o eixo.

   O filtro já existia — mas morava dentro de computeIndicadores, ou
   seja, só a aba ESTRATÉGIAS enxergava. É a mesma divergência de
   universos que já nos mordeu antes com o corte de liquidez. Agora ele
   fica AQUI, na função que constrói o dataset, e todo consumidor herda:
   RESULTADOS, ESTRATÉGIAS, ranking, indicadores e cesta encadeada.

   Sobre "detectar automaticamente que foi grupamento": testei razão de
   preço, razão de quantidade invertida e amplitude do pregão. Nenhuma
   separa evento societário de queda real. O caso que quebra todas é
   AMER3 em 12/01/2023, que caiu 77% pela fraude e tem exatamente a
   mesma assinatura de um desdobramento 1:4. Então não há classificação:
   há uma regra só, e ela vale para os dois casos.

   REGRA: noite com |gap| acima de LIMITE_GAP não entra na conta daquele
   ativo naquele dia. Vale nos dois sentidos. Se for evento societário,
   o dinheiro nunca existiu. Se for movimento real, um dia de -77% num
   teste de 918 pregões destrói qualquer estatística de qualquer jeito e
   tem que ser lido à parte, não diluído na média.

   Calibração: dos 227.882 gaps overnight da base, o percentil 99,95 é
   15,7%. Acima de 20% sobram 85 casos, 0,037% do total. Na cesta padrão
   o segundo maior gap de toda a história é 11,1% (PETR4) — o de MGLU3
   era 80 vezes maior que qualquer outro. O corte separa as duas
   populações com folga larga dos dois lados.

   A faixa entre 12% e 20% só cai fora quando o NÍVEL de preço se desloca
   junto com o gap (mediana dos 5 pregões antes contra os 5 depois). Gap
   grande que volta no dia seguinte é notícia; gap grande que vira o novo
   patamar é evento.
   ============================================================ */
export const LIMITE_GAP = 0.20;
export const LIMITE_GAP_COM_NIVEL = 0.12;

function medianaDeFech(arr, ini, fim) {
  const v = [];
  for (let i = Math.max(0, ini); i <= Math.min(arr.length - 1, fim); i++)
    if (arr[i].fech > 0) v.push(arr[i].fech);
  if (v.length < 3) return NaN;
  v.sort((a, b) => a - b);
  return v[Math.floor(v.length / 2)];
}

/* Calcula overnight e variação do dia sobre uma série JÁ ORDENADA por data,
   respeitando furo de calendário e descartando noite contaminada.
   Não muta nada: devolve mapas indexados por ts.

   Serve tanto para a série normal de um ticker quanto para a série emendada
   pelo encadeamento (EMBR3+EMBJ3). As duas TÊM que aplicar o mesmo filtro,
   senão volta a existir dado que uma aba vê e a outra não. */
export function calcularOvernight(arr, posNoCalendario, fee, ativo = "") {
  const over = new Map(), varDia = new Map(), furo = new Map(), eventos = [];
  /* linhas guarda os DOIS preços da noite (fechamento anterior e abertura
     seguinte). O RESULTADOS precisa deles em separado, não só do gap: com
     valor investido e arredondamento de lote, o peso efetivo de cada papel
     não é o valor nominal, e a conta tem que ser feita em reais. */
  const linhas = new Map();
  for (let i = 0; i < arr.length; i++) {
    const row = arr[i];
    if (i === 0) { over.set(row.ts, null); varDia.set(row.ts, null); furo.set(row.ts, 0); continue; }
    const prev = arr[i - 1];
    const saltos = posNoCalendario.get(row.ts) - posNoCalendario.get(prev.ts);
    if (saltos !== 1 || !(prev.fech > 0) || !(row.abertura > 0)) {
      over.set(row.ts, null); varDia.set(row.ts, null);
      furo.set(row.ts, saltos > 1 ? saltos - 1 : 0);
      continue;
    }
    const g = row.abertura / prev.fech - 1 - fee;
    const vd = row.fech / prev.fech - 1;
    furo.set(row.ts, 0);

    const abs = Math.abs(g);
    let contaminado = abs > LIMITE_GAP;
    let razaoNivel = NaN;
    if (!contaminado && abs > LIMITE_GAP_COM_NIVEL) {
      const antes = medianaDeFech(arr, i - 5, i - 1);
      const depois = medianaDeFech(arr, i, i + 4);
      razaoNivel = antes > 0 ? depois / antes : NaN;
      contaminado = Number.isFinite(razaoNivel) &&
        Math.abs(razaoNivel / (1 + g) - 1) < 0.15;
    }
    if (contaminado) {
      over.set(row.ts, null); varDia.set(row.ts, null);
      eventos.push({
        ativo, ts: row.ts, gap: g, varDia: vd,
        fechAnt: prev.fech, abertura: row.abertura,
        qtdAnt: prev.qtd ?? null, qtd: row.qtd ?? null,
        volAnt: prev.vol ?? null, vol: row.vol ?? null,
        razaoPreco: row.abertura / prev.fech,
        razaoNivel: Number.isFinite(razaoNivel) ? razaoNivel : null,
      });
      continue;
    }
    over.set(row.ts, g); varDia.set(row.ts, vd);
    linhas.set(row.ts, { fechAnt: prev.fech, abertura: row.abertura, fech: row.fech });
  }
  return { over, varDia, furo, eventos, linhas };
}

/* Dataset derivado da base acumulada: calcula overnight, var. do dia e posição no range.
 *
 * v17 — DETECTOR DE FURO. Antes, "pregão anterior" era simplesmente a linha
 * anterior do próprio ativo. Quando faltava um pregão na base (a coleta do
 * COTAHIST falha, a B3 atrasa a publicação), o overnight passava a ser
 * calculado contra um fechamento de dois ou três dias atrás e entrava no
 * ranking e no backtest como se fosse gap de uma noite — errado, e sem nada
 * na tela avisando.
 *
 * Agora o calendário do mercado é a união das datas de TODOS os ativos. Se o
 * pregão imediatamente anterior existe no calendário mas falta neste ativo,
 * o overnight não é calculado: fica null e a linha é marcada com `furo`.
 * Medido na base de 27/08/2026: atinge 0,11% dos pares, ou seja, descarta
 * quase nada e pega exatamente o caso patológico. */
export function computeDataset(store, feePct) {
  const fee = feePct / 100;
  const byTicker = new Map();

  /* 1ª passada: calendário do mercado */
  const allDates = new Set();
  const arrays = new Map();
  for (const [ativo, m] of store) {
    const arr = Array.from(m.entries())
      .map(([ts, r]) => ({ ts, ...r }))
      .sort((a, b) => a.ts - b.ts);
    for (const row of arr) allDates.add(row.ts);
    arrays.set(ativo, arr);
  }
  const dates = Array.from(allDates).sort((a, b) => a - b);
  const posNoCalendario = new Map(dates.map((ts, i) => [ts, i]));

  /* 2ª passada: overnight só quando o pregão anterior é mesmo o anterior,
     e só quando a noite não foi contaminada por evento societário. */
  const eventos = [];
  for (const [ativo, arr] of arrays) {
    const calc = calcularOvernight(arr, posNoCalendario, fee, ativo);
    eventos.push(...calc.eventos);
    for (const row of arr) {
      row.over = calc.over.get(row.ts) ?? null;
      row.varDia = calc.varDia.get(row.ts) ?? null;
      row.furo = calc.furo.get(row.ts) ?? 0;
      const range = row.maxima - row.minima;
      row.posRange = range > 0 ? (row.fech - row.minima) / range : 0.5;
    }
    byTicker.set(ativo, arr);
  }
  eventos.sort((a, b) => b.ts - a.ts);
  return { byTicker, dates, eventos, posNoCalendario };
}

/* ---------- calendário: último pregão que já deveria ter COTAHIST ---------- */
/* Feriados da B3. Se faltar algum, o único efeito é o aviso de base atrasada
   aparecer indevidamente no dia seguinte ao feriado — nada quebra. */
const FERIADOS_B3 = new Set([
  "2026-01-01", "2026-02-16", "2026-02-17", "2026-04-03", "2026-04-21",
  "2026-05-01", "2026-06-04", "2026-09-07", "2026-10-12", "2026-11-02",
  "2026-11-15", "2026-11-20", "2026-12-24", "2026-12-25", "2026-12-31",
  "2027-01-01", "2027-02-08", "2027-02-09", "2027-03-26", "2027-04-21",
  "2027-05-01", "2027-05-27", "2027-09-07", "2027-10-12", "2027-11-02",
  "2027-11-15", "2027-11-20", "2027-12-24", "2027-12-25", "2027-12-31",
]);

export function ultimoPregaoEsperado(agora = new Date()) {
  const iso = agora.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  const hora = +agora.toLocaleString("en-GB", { timeZone: "America/Sao_Paulo", hour: "2-digit", hour12: false });
  const [y, m, d] = iso.split("-").map(Number);
  /* A B3 publica o COTAHIST do dia perto das 22h. Com o limiar em 19h o app
     acusava atraso falso todas as noites entre 19h e 22h; 23h dá uma hora de
     folga depois da coleta das 22h antes de considerar que faltou mesmo. */
  let cur = new Date(Date.UTC(y, m - 1, d));
  if (hora < 23) cur = new Date(cur.getTime() - 86400000);
  for (let i = 0; i < 15; i++) {
    const dow = cur.getUTCDay();
    const key = cur.toISOString().slice(0, 10);
    if (dow !== 0 && dow !== 6 && !FERIADOS_B3.has(key)) return cur.getTime();
    cur = new Date(cur.getTime() - 86400000);
  }
  return cur.getTime();
}

/* ============================================================
   v17 — CESTA OVERNIGHT PADRÃO
   Benchmark fixo contra o qual todo grupo do RESULTADOS é comparado.
   ============================================================ */
export const CESTA_PADRAO = ["MGLU3", "PRIO3", "PETR4", "CMIN3", "EMBJ3", "BRAV3"];

/* Dois papéis da cesta trocaram de ticker no meio da série. As emendas são
   contínuas em preço (EMBR3 fecha 86,99 em 31/10/2025 e EMBJ3 abre 88,55 em
   03/11/2025; RRRP3 fecha 22,87 em 06/09/2024 e BRAV3 abre 23,10 em
   09/09/2024), então não houve grupamento nem desdobramento e dá para
   encadear. Sem encadear, a curva da cesta só começa em nov/2025. */
export const ENCADEAMENTO = {
  EMBJ3: ["EMBR3"], BRAV3: ["RRRP3"],
  /* v28 — emendas novas, todas conferidas na base: o fechamento do
     antecessor e a abertura do sucessor são contínuos, então não houve
     grupamento nem desdobramento no meio.
       ARZZ3 fecha 48,65 em 31/07/2024 → AZZA3 abre 49,00 em 01/08/2024
       MRFG3 fecha 21,12 em 22/09/2025 → MBRF3 abre 21,20 em 23/09/2025
       VIIA3 fecha  0,75 em 19/09/2023 → BHIA3 abre  0,77 em 20/09/2023
     SOMA3 e BRFS3 ficam FORA de propósito: eles entraram nas fusões por
     relação de troca (SOMA3 fecha 5,94 contra AZZA3 abrindo 49,00; BRFS3
     fecha 17,95 contra MBRF3 abrindo 21,20). Emendar ali inventaria um gap
     de centenas de por cento — não é continuidade de preço, é conversão
     de ação. */
  AZZA3: ["ARZZ3"], MBRF3: ["MRFG3"], BHIA3: ["VIIA3"],
  /* v35 — seis trocas de código que ficaram de fora. Sem a emenda, o papel
     novo entrava nas estratégias sem o histórico antigo (MOTV3 passou meses
     sem os 120 pregões que o Prêmio e o Elástico pedem) e a propensão do
     papel começava do zero. Todas conferidas na base, preço contínuo:
       ELET3 fecha 58,68 em 07/11/2025 → AXIA3 abre 59,36 em 10/11/2025
       ELET6 fecha 61,94 em 07/11/2025 → AXIA6 abre 63,48 em 10/11/2025
       CCRO3 fecha 13,45 em 30/04/2025 → MOTV3 abre 13,27 em 02/05/2025
       NTCO3 fecha 10,80 em 01/07/2025 → NATU3 abre 10,64 em 02/07/2025
       TRPL4 fecha 24,20 em 14/11/2024 → ISAE4 abre 24,20 em 18/11/2024
       ALSO3 fecha 23,33 em 24/10/2023 → ALOS3 abre 22,55 em 25/10/2023
     AXIA7 fica fora: é outra classe (abre 48,65 em 22/12/2025), não é
     continuação da ELET6. */
  AXIA3: ["ELET3"], AXIA6: ["ELET6"], MOTV3: ["CCRO3"],
  NATU3: ["NTCO3"], ISAE4: ["TRPL4"], ALOS3: ["ALSO3"],
};

/* v35 — fora do universo das estratégias. IBOV11 é o próprio índice
   (abertura = máxima = mínima = fechamento, em pontos): passava no piso de
   liquidez e chegou a ser escolhido pelo Prêmio, pelo Placar e pelo Cabo de
   Guerra, mas não é papel que se compre. Continua na base (aba BASE). */
export const FORA_DO_UNIVERSO = new Set(["IBOV11"]);

/* Série de um papel emendada com seus antecessores, com overnight E variação
   do dia. Reaplica sobre a série emendada tanto o detector de furo quanto o
   filtro de evento societário — o mesmo calcularOvernight da base normal,
   para não existir número que uma aba enxerga e a outra não. */
export function serieEncadeada(ds, ticker, encadear, feePct) {
  const fee = feePct / 100;
  const partes = [];
  if (encadear && ENCADEAMENTO[ticker]) {
    for (const ant of ENCADEAMENTO[ticker]) {
      const a = ds.byTicker.get(ant);
      if (a) partes.push(...a);
    }
  }
  const atual = ds.byTicker.get(ticker);
  if (atual) partes.push(...atual);
  if (partes.length === 0) return { over: new Map(), varDia: new Map(), linhas: new Map() };
  const arr = Array.from(new Map(partes.map((r) => [r.ts, r])).values()).sort((a, b) => a.ts - b.ts);
  const pos = ds.posNoCalendario ?? new Map(ds.dates.map((ts, i) => [ts, i]));
  const calc = calcularOvernight(arr, pos, fee, ticker);
  const over = new Map(), varDia = new Map();
  for (const [ts, v] of calc.over) if (v != null) over.set(ts, v);
  for (const [ts, v] of calc.varDia) if (v != null) varDia.set(ts, v);
  return { over, varDia, linhas: calc.linhas };
}

export function overEncadeado(ds, ticker, encadear, feePct) {
  return serieEncadeada(ds, ticker, encadear, feePct).over;
}

/* ============================================================
   v28 — EMENDA DE TICKER NO MOTOR DAS ESTRATÉGIAS

   A emenda existia só na cesta e nos grupos do RESULTADOS. O backtest
   e o ranking liam `ds.byTicker` cru, então o resultado de MBRF3 ficava
   pendurado em MRFG3, o de AZZA3 em ARZZ3 e o de BHIA3 em VIIA3 —
   tickers que não existem mais e que ninguém consegue comprar hoje.
   Aqui a base é reescrita uma vez: o sucessor recebe a série emendada
   e o antecessor sai do universo, para o mesmo pregão não entrar duas
   vezes. O overnight da série emendada é recalculado pelo mesmo
   `calcularOvernight` de sempre, então o detector de furo e o filtro de
   evento societário continuam valendo na costura.
   ============================================================ */
export function dsEncadeado(ds, feePct) {
  if (!ds) return ds;
  const fee = feePct / 100;
  const pos = ds.posNoCalendario ?? new Map(ds.dates.map((ts, i) => [ts, i]));
  const byTicker = new Map(ds.byTicker);
  for (const [suc, antecessores] of Object.entries(ENCADEAMENTO)) {
    const atual = ds.byTicker.get(suc);
    if (!atual) continue;
    const partes = [];
    let emendou = false;
    for (const ant of antecessores) {
      const a = ds.byTicker.get(ant);
      if (a && a.length) { partes.push(...a); emendou = true; }
    }
    if (!emendou) continue;
    partes.push(...atual);
    const arr = Array.from(new Map(partes.map((r) => [r.ts, { ...r }])).values())
      .sort((a, b) => a.ts - b.ts);
    const calc = calcularOvernight(arr, pos, fee, suc);
    for (const row of arr) {
      row.over = calc.over.get(row.ts) ?? null;
      row.varDia = calc.varDia.get(row.ts) ?? null;
      row.furo = calc.furo.get(row.ts) ?? 0;
      const range = row.maxima - row.minima;
      row.posRange = range > 0 ? (row.fech - row.minima) / range : 0.5;
    }
    byTicker.set(suc, arr);
    for (const ant of antecessores) byTicker.delete(ant);
  }
  return { ...ds, byTicker };
}

/* ============================================================
   v18 — CESTA POR VALOR, BACKTESTADA NO PERÍODO INTEIRO

   Antes, a cesta padrão era uma lista fixa de tickers em peso igual, e na
   aba RESULTADOS ela só era plotada nas noites em que havia lançamento
   manual. Com um lançamento, um ponto no gráfico. Não dava para ver o
   histórico da própria cesta.

   Agora a cesta é [{ativo, valor}], editável e persistida, e a curva é
   RECONSTRUÍDA do COTAHIST em qualquer intervalo pedido — não depende de
   lançamento nenhum. É a mesma conta da aba OPERAR: o valor vira lotes,
   lote vira ações, e o retorno da noite é resultado/compra. O
   arredondamento de lote aparece no número em vez de sumir numa média
   ponderada teórica.

   Grupo de escolha diária (o MIX) continua só podendo ser plotado nas
   noites lançadas — ali a cesta muda todo dia e não existe o que
   reconstruir. Essa diferença é do problema, não do código. */
export function serieCestaValores(ds, cesta, encadear, feePct, loteDe = () => LOTE_PADRAO) {
  const membros = (cesta || []).filter((c) => c && c.ativo && c.valor > 0);
  if (membros.length === 0) return [];
  const series = membros.map((m) => ({ ...m, s: serieEncadeada(ds, m.ativo, encadear, feePct) }));
  const fee = (feePct || 0) / 100;
  const out = [];
  for (const ts of ds.dates) {
    let compra = 0, resultado = 0, sobra = 0, n = 0;
    const itens = [];
    for (const m of series) {
      const l = m.s.linhas.get(ts);
      if (!l || !(l.fechAnt > 0)) continue;
      const tam = loteDe(m.ativo) > 0 ? loteDe(m.ativo) : LOTE_PADRAO;
      const lotes = lotesDe(m.valor, l.fechAnt, tam);
      const acoes = lotes * tam;
      if (acoes <= 0) continue;
      const c = acoes * l.fechAnt;
      compra += c;
      sobra += m.valor - c;
      const res = acoes * (l.abertura - l.fechAnt) - c * fee;
      resultado += res;
      itens.push({ ativo: m.ativo, compra: c, resultado: res });
      n++;
    }
    if (compra > 0) out.push({ ts, ret: resultado / compra, compra, resultado, sobra, n, itens });
  }
  return out;
}

/* ============================================================
   v22 — REGIME DE ACUMULAÇÃO: BASE FIXA vs. POSIÇÃO

   O app tinha um erro silencioso: todo resultado era acumulado por
   juros compostos. Isso pressupõe reinvestir o lucro, e o overnight
   aqui não reinveste — entra o MESMO valor nominal toda noite e o
   lucro sai para o caixa. A base nunca cresce.

   Com base fixa, cada noite parte do mesmo capital, então o acumulado
   é SOMA dos retornos, não produto. Compor inventava juros sobre
   dinheiro que nunca voltou para a mesa: na cesta de 6 papéis, de
   01/2023 a 09/2026, o app mostrava 140,5% onde o real são 100,2%.

   A divisão é a MESMA da regra da taxa, e não é coincidência:

     OPERA    → compra e vende toda noite, base fixa, paga taxa,
                acumula por SOMA.
     POSICAO  → compra e fica, a posição flutua e nada é sacado,
                não paga taxa, acumula COMPOSTO.

   POS, IBOV e renda fixa são POSICAO. A carteira OVER, as estratégias
   e um benchmark em modo "comprar toda noite" são OPERA.

   `eq` continua valendo "1 = ponto de partida" nos dois regimes, para
   que todo o resto do app siga lendo `eq - 1` sem saber de nada.
   ============================================================ */
export const OPERA = "opera";
export const POSICAO = "posicao";
export const acumIdent = (reg) => (reg === POSICAO ? 1 : 0);
export const acumJunta = (reg, a, v) => (reg === POSICAO ? a * (1 + v) : a + v);
export const acumFecha = (reg, a) => (reg === POSICAO ? a - 1 : a);
export function acumTotal(rets, reg) {
  let a = acumIdent(reg);
  for (const v of rets) if (v != null) a = acumJunta(reg, a, v);
  return acumFecha(reg, a);
}
/* passo da curva de patrimônio (eq parte de 1 nos dois regimes) */
export const eqPasso = (reg, eq, v) => (reg === POSICAO ? eq * (1 + v) : eq + v);
/* Drawdown na régua certa. Em POSICAO a queda é relativa ao pico, porque o
   capital encolheu junto. Em base fixa o capital NÃO encolhe: perder 5% do
   capital depois de acumular 80% é uma queda de 5 pontos, não de 2,8%.
   Medir pelo pico subestimava o tombo justamente na parte recente da série. */
export const ddPasso = (reg, eq, peak) => (reg === POSICAO ? eq / peak - 1 : eq - peak);
/* Regime de um benchmark, a partir da sua especificação. */
export function regimeDoBench(spec) {
  if (!spec) return POSICAO;
  if (spec.type === "ticker") return spec.modo === "over" ? OPERA : POSICAO;
  if (spec.type === "custom") return spec.modo === "pos" ? POSICAO : OPERA;
  return POSICAO; // rf
}

/* Estatísticas no mesmo formato das estratégias, para a cesta poder entrar
   no MESMO gráfico e na MESMA tabela do backtest — que era o pedido:
   comparar o overnight padrão com as outras estratégias lado a lado. */
export function statsDaCurva(serie, tsIni = null, tsFim = null) {
  const pts = serie.filter((r) => (tsIni == null || r.ts >= tsIni) && (tsFim == null || r.ts <= tsFim));
  if (pts.length === 0) return null;
  const vals = pts.map((r) => r.ret);
  const media = vals.reduce((a, b) => a + b, 0) / vals.length;
  const dp = Math.sqrt(vals.reduce((a, v) => a + (v - media) ** 2, 0) / (vals.length - 1 || 1));
  let eq = 1, peak = 1, mdd = 0;
  const curva = pts.map((r) => {
    eq = eqPasso(OPERA, eq, r.ret);
    if (eq > peak) peak = eq;
    mdd = Math.min(mdd, ddPasso(OPERA, eq, peak));
    /* v31 — a curva carrega o que a noite comprou (itens/compra) e a data da
       COMPRA. É isso que permite recortar o período depois, sem rodar de novo. */
    return { ts: r.ts, tsCompra: r.tsCompra ?? null, ret: r.ret, eq, itens: r.itens, compra: r.compra };
  });
  /* Contribuição por ativo no MESMO formato das estratégias, senão o painel
     "Contribuição de cada ativo" quebra ao receber a cesta.
     v22 — sem escalar pelo patrimônio acumulado. Aquilo existia para fechar
     com um total composto e tinha um efeito colateral feio: noite recente
     pesava mais que noite antiga na atribuição, só porque o `acum` tinha
     crescido. Em base fixa toda noite vale o mesmo, e a soma das
     contribuições fecha com o total naturalmente. */
  const contrib = new Map(), vezes = new Map();
  for (const r of pts) {
    for (const it of (r.itens || [])) {
      const c = it.resultado / r.compra;
      contrib.set(it.ativo, (contrib.get(it.ativo) ?? 0) + c);
      vezes.set(it.ativo, (vezes.get(it.ativo) ?? 0) + 1);
    }
  }
  const total = eq - 1;
  const porAtivo = Array.from(contrib.entries())
    .map(([ativo, c]) => ({
      ativo, contrib: c, vezes: vezes.get(ativo) ?? 0,
      share: total > 0.0001 ? c / total : null,
    }))
    .sort((a, b) => b.contrib - a.contrib);
  return {
    curva, porAtivo,
    stats: {
      total, media, dp,
      posPct: vals.filter((v) => v > 0).length / vals.length,
      pior: Math.min(...vals), melhor: Math.max(...vals), mdd,
      n: vals.length, semOperar: 0,
      noitesPossiveis: vals.length,
      nAtivos: porAtivo.length,
    },
  };
}

/* ============================================================
   v25 — A NOITE PELA DATA DA COMPRA

   Os motores guardam o resultado da noite na data da VENDA, porque é
   ali que o `over` existe na base (abertura de D+1 / fechamento de D).
   Só que o operador pensa pela data da COMPRA: é a "cesta de 08/09" do
   RESULTADOS e a coluna "compra" do placar do OPERAR.

   Com recorte por mês essa diferença ficava escondida nas pontas. Com
   recorte por dia ela aparece inteira: pedir "de 08/09 a 10/09" e
   receber a noite comprada em 05/09 é uma noite em três fora do lugar.
   E o RESULTADOS tinha o defeito de verdade: o grupo era plotado pela
   compra e o Overnight padrão pela venda, então no escopo "só as noites
   que operei" o pareamento comparava a cesta de 08/09 com a noite
   anterior do padrão.

   Regra única daqui em diante, nas abas que comparam operação overnight
   (COMPARAR, SINAIS DO DIA e RESULTADOS):
     - uma noite pertence ao período quando a COMPRA cai entre De e Até;
     - no gráfico, cada ponto é rotulado pela data da compra.
   Os motores continuam indexando pela venda — só a borda do período e o
   rótulo mudam, e as duas coisas passam por estas funções.
   ============================================================ */
export function compraDaNoite(ds, tsVenda) {
  const i = ds?.posNoCalendario?.get(tsVenda);
  return i != null && i > 0 ? ds.dates[i - 1] : null;
}
export function vendaDaNoite(dates, tsCompra) {
  if (!dates || dates.length === 0) return null;
  let lo = 0, hi = dates.length - 1, ans = -1;
  while (lo <= hi) {                       // primeiro pregão estritamente depois da compra
    const mid = (lo + hi) >> 1;
    if (dates[mid] > tsCompra) { ans = mid; hi = mid - 1; } else lo = mid + 1;
  }
  return ans >= 0 ? dates[ans] : null;
}

/* Cores dos grupos: as mesmas no RESULTADOS e no COMPARAR, para o grupo
   ser reconhecido de uma aba para a outra. */
const CORES_GRUPO = ["#06D6A0", "#C77DFF", "#4CC9F0", "#F72585", "#FF9E00", "#B5E48C"];
function corDoGrupo(g, i) {
  return g?.tipo === "reais" ? T.amber : CORES_GRUPO[(i < 0 ? 0 : i) % CORES_GRUPO.length];
}

/* Uma CESTA é o conjunto de compras de um grupo numa data. Saiu de dentro
   da aba RESULTADOS para o COMPARAR fazer exatamente a mesma conta: o
   retorno da noite é resultado ÷ capital que de fato entrou, já líquido da
   taxa — o arredondamento de lote aparece no número. */
export function cestasDoGrupo(itens, feePct, loteDe = () => LOTE_PADRAO) {
  const m = new Map();
  for (const it of itens || []) {
    if (!m.has(it.dataEnvio)) m.set(it.dataEnvio, []);
    m.get(it.dataEnvio).push(it);
  }
  return Array.from(m.entries()).sort((a, b) => a[0] - b[0]).map(([ts, lista]) => {
    let compra = 0, resultado = 0, sobra = 0, custo = 0, comDado = 0, positivos = 0, semValor = 0;
    const porItem = [];
    for (const it of lista) {
      if (!(it.valorInvestido > 0) && !(it.qtd > 0)) semValor++;
      const c = contaItem(it, feePct, loteDe(it.ticker));
      if (!c) continue;
      sobra += c.sobra;
      if (c.resultado != null) {
        compra += c.compra; resultado += c.resultado; custo += c.custo; comDado++;
        if (c.resultado > 0) positivos++;
        porItem.push({ ativo: it.ticker, compra: c.compra, resultado: c.resultado });
      }
    }
    return {
      ts, itens: lista, compra, resultado, sobra, custo, comDado, positivos, semValor, porItem,
      retorno: compra > 0 ? resultado / compra : null,
    };
  });
}

/* Um grupo do RESULTADOS no formato das estratégias do backtest ({curva,
   porAtivo, stats}), para entrar no MESMO gráfico, na MESMA tabela e no
   MESMO painel de contribuição por ativo do COMPARAR.

   Cada cesta vira uma noite. Só entra cesta com resultado E cuja venda já
   está na base: sem o pregão da venda, as estratégias não têm aquela noite
   e o grupo esticaria o eixo sozinho. `ateTs` já chega travado no último
   pregão avaliável da rodada, pelo mesmo motivo.

   SEM SINAL, aqui, conta os pregões entre a primeira e a última cesta em
   que o grupo não recebeu lançamento — antes da primeira cesta o grupo não
   existia, e contar aquilo como "não operou" seria inventar buraco. */
export function resDoGrupo(cestas, ds, deTs = -Infinity, ateTs = Infinity) {
  if (!ds || !cestas) return null;
  const pts = [];
  for (const c of cestas) {
    if (c.retorno == null || c.ts < deTs || c.ts > ateTs) continue;
    const tsVenda = vendaDaNoite(ds.dates, c.ts);
    if (tsVenda == null) continue;
    pts.push({ ts: tsVenda, tsCompra: c.ts, ret: c.retorno, compra: c.compra, itens: c.porItem });
  }
  if (pts.length === 0) return null;
  const r = statsDaCurva(pts);
  if (!r) return null;
  const a = pts[0].tsCompra, b = pts[pts.length - 1].tsCompra;
  let possiveis = 0;
  for (const d of ds.dates) if (d >= a && d <= b) possiveis++;
  possiveis = Math.max(possiveis, pts.length);
  r.stats.noitesPossiveis = possiveis;
  r.stats.semOperar = possiveis - pts.length;
  return r;
}

/* ============================================================
   v31 — RECORTE DE UM RESULTADO JÁ CALCULADO

   O backtest de uma noite não depende do período escolhido: a escolha do
   papel olha só para trás (janela do indicador) e a venda é na abertura
   seguinte. Mudar o De/Até nunca muda a noite, muda apenas QUAIS noites
   entram na conta. Então o app roda o backtest uma vez na base inteira e
   esta função corta o pedaço pedido, refazendo a curva, as estatísticas e
   a contribuição por ativo. Rodar de novo só faz sentido quando muda um
   PARÂMETRO (piso de liquidez, Top N, janela, preço mínimo...).

   `permitidas`, quando vem, restringe às noites daquele conjunto (é o que
   faz o escopo "só as noites que operei").
   ============================================================ */
export function recortarRes(res, ds, de = -Infinity, ate = Infinity, permitidas = null) {
  if (!res || res.erro || !Array.isArray(res.curva)) return res;
  const pts = [];
  for (const p of res.curva) {
    const tsC = p.tsCompra ?? (ds ? compraDaNoite(ds, p.ts) : null) ?? p.ts;
    if (tsC < de || tsC > ate) continue;
    if (permitidas && !permitidas.has(tsC)) continue;
    pts.push({ ...p, tsCompra: tsC });
  }
  if (pts.length === 0) return { erro: "Nenhuma noite neste recorte." };

  let eq = 1, peak = 1, mdd = 0;
  const curva = pts.map((p) => {
    eq = eqPasso(OPERA, eq, p.ret);
    if (eq > peak) peak = eq;
    mdd = Math.min(mdd, ddPasso(OPERA, eq, peak));
    return { ...p, eq };
  });
  const rets = curva.map((p) => p.ret);
  const media = rets.reduce((a, b) => a + b, 0) / rets.length;
  const dp = Math.sqrt(rets.reduce((a, v) => a + (v - media) ** 2, 0) / (rets.length - 1 || 1));
  const total = eq - 1;

  /* contribuição por ativo, na mesma convenção dos motores: peso igual entre
     os papéis da noite (estratégias) ou resultado ÷ capital da cesta (grupos) */
  const contrib = new Map(), vezes = new Map();
  for (const p of curva) {
    const itens = p.itens || [];
    for (const it of itens) {
      const c = it.r != null ? it.r / itens.length
        : (p.compra > 0 && it.resultado != null ? it.resultado / p.compra : null);
      if (c == null) continue;
      contrib.set(it.ativo, (contrib.get(it.ativo) ?? 0) + c);
      vezes.set(it.ativo, (vezes.get(it.ativo) ?? 0) + 1);
    }
  }
  const porAtivo = Array.from(vezes.entries())
    .map(([ativo, vz]) => {
      const c = contrib.get(ativo) ?? null;
      return { ativo, vezes: vz, contrib: c, share: c != null && total > 0.0001 ? c / total : null };
    })
    .sort((a, b) => (b.contrib ?? 0) - (a.contrib ?? 0) || b.vezes - a.vezes);

  /* noites possíveis dentro do recorte: com o escopo "operadas" são as noites
     lançadas; no intervalo inteiro, os pregões em que a estratégia já existia */
  const pDe = Math.max(de, res.possivelDe ?? curva[0].tsCompra);
  const pAte = Math.min(ate, res.possivelAte ?? curva[curva.length - 1].tsCompra);
  let possiveis = 0;
  if (permitidas) {
    for (const ts of permitidas) if (ts >= pDe && ts <= pAte) possiveis++;
  } else if (ds) {
    for (const d of ds.dates) if (d >= pDe && d <= pAte) possiveis++;
  }
  possiveis = Math.max(possiveis, curva.length);

  const n = rets.length;
  const acerto = rets.filter((v) => v > 0).length / n;
  return {
    ...res,
    curva, rets, ts: curva.map((p) => p.ts),
    porAtivo, total, media, dp, mdd, n, acerto,
    pior: Math.min(...rets), melhor: Math.max(...rets),
    sharpe: dp > 0 ? (media / dp) * Math.sqrt(252) : null,
    cobertura: n / possiveis,
    nAtivos: porAtivo.length,
    recorte: { de: pDe, ate: pAte },
    stats: {
      total, media, dp, mdd, n,
      noitesPossiveis: possiveis, semOperar: possiveis - n,
      posPct: acerto, pior: Math.min(...rets), melhor: Math.max(...rets),
      nAtivos: porAtivo.length,
    },
  };
}

/* Aplica o recorte no pacote inteiro do motor das 10 estratégias. */
export function recortarPacote(pack, ds, de, ate, permitidas = null) {
  if (!pack) return pack;
  const out = {};
  for (const [k, v] of Object.entries(pack)) {
    if (k === "__correl") continue;
    out[k] = recortarRes(v, ds, de, ate, permitidas);
  }
  out.__correl = correlEntreEstrategias(out);
  return out;
}

/* Compatibilidade: a lista antiga em peso igual vira uma cesta de valores
   iguais, então quem chamava serieCestaPadrao continua funcionando. */
export function serieCestaPadrao(ds, encadear, feePct, cesta = null, loteDe) {
  const c = cesta && cesta.length
    ? cesta
    : CESTA_PADRAO.map((a) => ({ ativo: a, valor: 10000 }));
  return serieCestaValores(ds, c, encadear, feePct, loteDe);
}

/* ============================================================
   v17 — CONTA DO RESULTADOS
   Você informa o VALOR por ativo; o app converte em lotes e devolve o
   resultado financeiro efetivo, já líquido da taxa.
   ============================================================ */

/* Lote padrão 100 (ações e units). FII negocia em lote 1 e ETF costuma ser
   10, e o COTAHIST consolidado não traz essa classificação — por isso o
   tamanho fica editável por ticker, guardado em ovr3:lotes. */
export const LOTE_PADRAO = 100;

/* Arredonda para o lote mais próximo, com mínimo de 1 lote mesmo que isso
   estoure a fatia informada — decisão do Thiago. */
export function lotesDe(valor, preco, lote) {
  const tam = lote > 0 ? lote : LOTE_PADRAO;
  if (!(valor > 0) || !(preco > 0)) return 0;
  return Math.max(1, Math.round(valor / (preco * tam)));
}

/* retorno % desta conta bate exatamente com o overnight do backtest:
   resultado / compra  ==  abertura/fechamento - 1 - taxa  */
/* v33 — valor padrão por papel na aba OPERAR e em tudo que vai para o
   RESULTADOS pela ★. Começa em R$ 10.000; o operador muda se quiser. */
export const APORTE_PADRAO = 10000;

/* v33 — valor → ações, sempre para BAIXO no lote (a mesma conta da aba
   OPERAR): nunca compra mais do que o valor informado. Não dá 1 lote → 0. */
export function acoesDoValor(valor, preco, lote = LOTE_PADRAO) {
  const tam = lote > 0 ? lote : LOTE_PADRAO;
  if (!(valor > 0) || !(preco > 0)) return null;
  return Math.floor(valor / preco / tam + 1e-9) * tam;
}

/* v33 — quantidade digitada → múltiplo do lote mais próximo (mínimo 1 lote). */
export function arredondaLote(qtd, lote = LOTE_PADRAO) {
  const tam = lote > 0 ? lote : LOTE_PADRAO;
  if (!(qtd > 0)) return 0;
  return Math.max(tam, Math.round(qtd / tam) * tam);
}

export function contaItem(item, feePct, lote) {
  const preco = item?.precoEntrada;
  if (!(preco > 0)) return null;
  const tam = lote > 0 ? lote : LOTE_PADRAO;
  /* v33 — item com `qtd` gravada (ações de fato compradas) usa a quantidade;
     itens antigos, sem `qtd`, seguem a regra de antes (lote mais próximo do
     valor), para o histórico lançado não mudar de número. */
  const temQtd = item.qtd != null && Number.isFinite(item.qtd);
  const acoes = temQtd ? Math.max(0, item.qtd) : lotesDe(item.valorInvestido, preco, tam) * tam;
  const lotes = acoes / tam;
  const compra = acoes * preco;
  const custo = compra * ((feePct || 0) / 100);
  const sobra = (item.valorInvestido ?? 0) - compra;
  const a = item.abertura;
  /* v25 — papel sem valor informado não tem posição: sem isto, com a
     abertura já preenchida pelo COTAHIST, a linha mostrava RETORNO "NaN%"
     (0 ÷ 0) e o papel contava como noite operada no contador por ativo. */
  if (!(a > 0) || !(acoes > 0)) return { lotes, acoes, compra, custo, sobra, resultado: null, retorno: null };
  const resultado = acoes * (a - preco) - custo;
  return { lotes, acoes, compra, custo, sobra, resultado, retorno: resultado / compra };
}

/* ============================================================
   v26 — UMA SÓ DEFINIÇÃO DE LIQUIDEZ

   O piso de volume é a regra mais dura do app: papel abaixo dele não
   se opera, ponto. Só que a MÉDIA que decidia isso era medida de três
   formas diferentes, dependendo de quem perguntava:
     - estratégias e sinais: média de 20 pregões (liq20)
     - MÉDIA / APARADA / WIN e o ranking do OPERAR: média da JANELA
       escolhida no cabeçalho — 10, 21, 63, 105, 126 ou 252 pregões
     - teto de impacto no RESULTADOS: média de 60 pregões
   Com janela de 12 meses, papel que secou nos últimos meses passava:
   a média anual segurava o número muito depois de a liquidez ter ido
   embora. Agora existe uma função só, com janela de 20 pregões, e todo
   motor chama ela.

   A média é por pregão DA BASE, não por pregão do papel: a janela são
   os últimos 20 pregões do mercado, e o papel precisa ter negociado em
   pelo menos metade deles. Sem essa exigência, papel que negociou um
   dia só na janela apareceria com a liquidez daquele dia. É a mesma
   regra que o liq20 das estratégias já usava.
   ============================================================ */
export const JANELA_LIQ = 20;

/* ============================================================
   v29 — DOBRA DO READ ME
   Seção que abre e fecha. O READ ME cresceu para cobrir o app
   inteiro; sem comprimir, ninguém acha nada.
   ============================================================ */
function Dobra({ id, titulo, resumo, aberta, onToggle, children }) {
  return (
    <section id={"rm-" + id} style={{
      background: T.panel, border: `1px solid ${aberta ? T.amber : T.line}`,
      borderRadius: 10, marginBottom: 10, overflow: "hidden",
    }}>
      <button type="button" onClick={() => onToggle(id)} style={{
        width: "100%", textAlign: "left", background: "transparent", border: "none",
        padding: "14px 18px", cursor: "pointer", color: T.text, fontFamily: T.sans, display: "block",
      }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
          <b style={{ fontSize: 15, fontWeight: 650 }}>{titulo}</b>
          <span style={{ flex: 1 }} />
          <span style={{ fontFamily: T.mono, fontSize: 16, color: aberta ? T.amber : T.faint, lineHeight: 1 }}>
            {aberta ? "−" : "+"}
          </span>
        </div>
        {resumo && (
          <div style={{ fontSize: 12.5, color: T.faint, lineHeight: 1.6, marginTop: 5, paddingRight: 22 }}>{resumo}</div>
        )}
      </button>
      {aberta && <div style={{ padding: "0 18px 18px" }}>{children}</div>}
    </section>
  );
}

/* ============================================================
   v29 — QUADRO MÊS A MÊS (um por fonte)

   A matriz estava escrita dentro do JSX da aba, com a carteira
   amarrada por dentro. Virou componente: recebe um resultado de
   `computeMesames`/`mesamesDeCurva` e desenha. É o que permite
   empilhar quantos quadros você quiser, cada um com a própria fonte,
   sem duplicar uma linha de tabela.
   ============================================================ */
function QuadroMesAMes({
  titulo, cor, labelPeriodo, colLabels, colColor, metricOpts,
  res, metric, onMetric, onExport, onRemove, seletor, aviso, rodape,
}) {
  const KEYS = ["over", "pos", "bench", "ibov"];
  return (
    <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, overflow: "hidden", marginBottom: 16 }}>
      <div style={{
        padding: "11px 18px", borderBottom: `1px solid ${T.line}`,
        display: "flex", flexWrap: "wrap", gap: 14, alignItems: "center",
      }}>
        <span style={{ width: 10, height: 10, borderRadius: 2, background: cor ?? T.amber, display: "inline-block" }} />
        {seletor}
        {!seletor && <span style={{ fontFamily: T.mono, fontWeight: 700, fontSize: 14 }}>{titulo}</span>}
        <span style={{ flex: 1 }} />
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ fontFamily: T.mono, fontSize: 10.5, color: T.faint }}>matriz mostra</span>
          {metricOpts.map(([k, lb]) => (
            <Chip key={k} active={metric === k} onClick={() => onMetric(k)}>{lb}</Chip>
          ))}
        </div>
        {res && onExport && (
          <button onClick={onExport} style={{ ...btnStyle, color: T.amber, borderColor: T.amber }}>
            ⬇ imagem
          </button>
        )}
        {onRemove && (
          <button onClick={onRemove} title="remover este quadro"
            style={{ ...btnStyle, color: T.down, borderColor: T.line }}>
            ✕
          </button>
        )}
      </div>

      {aviso && (
        <div style={{ padding: "34px 18px", textAlign: "center", color: T.faint, fontSize: 13.5 }}>{aviso}</div>
      )}

      {!aviso && res && (
        <>
          <div style={{ padding: "10px 18px", borderBottom: `1px solid ${T.line}`, display: "flex", flexWrap: "wrap", gap: 18, fontFamily: T.mono, fontSize: 12.5, alignItems: "baseline" }}>
            <span style={{ color: T.faint }}>{labelPeriodo}</span>
            <span style={{ color: T.faint }}>acumulado:</span>
            {KEYS.map((k) => (
              <span key={k} style={{ color: res.total[k] == null ? T.faint : res.total[k] >= 0 ? T.up : T.down }}>
                <b style={{ color: colColor[k] }}>{colLabels[k]}</b> {res.total[k] == null ? "—" : fmtPct(res.total[k], 1)}
              </span>
            ))}
            {res.best && (
              <span style={{ color: colColor[res.best], fontWeight: 700 }}>★ melhor no período: {colLabels[res.best]}</span>
            )}
          </div>
          <div style={{ overflowX: "auto" }}>
            <table style={{ borderCollapse: "collapse", fontFamily: T.mono, fontSize: 11.5, width: "100%" }}>
              <thead>
                <tr style={{ color: T.faint, fontSize: 10, letterSpacing: 0.8 }}>
                  <th style={{ padding: "8px 10px", textAlign: "left", borderBottom: `1px solid ${T.line}` }}>ANO</th>
                  {MESES.map((m) => (
                    <th key={m} style={{ padding: "8px 6px", textAlign: "right", borderBottom: `1px solid ${T.line}` }}>{m.toUpperCase()}</th>
                  ))}
                  {KEYS.map((k) => (
                    <th key={k} style={{ padding: "8px 8px", textAlign: "right", borderBottom: `1px solid ${T.line}`, color: colColor[k], borderLeft: k === "over" ? `1px solid ${T.line}` : "none" }}>{colLabels[k]}</th>
                  ))}
                  <th style={{ padding: "8px 8px", textAlign: "center", borderBottom: `1px solid ${T.line}` }}>MELHOR</th>
                </tr>
              </thead>
              <tbody>
                {res.grid.map((g) => (
                  <tr key={g.year} className="rowhover">
                    <td style={{ padding: "6px 10px", fontWeight: 700 }}>{g.year}</td>
                    {g.meses.map((m, i) => {
                      const v = m[metric];
                      return (
                        <td key={i} style={{
                          padding: "6px 6px", textAlign: "right",
                          background: v == null ? "transparent" : v >= 0 ? "rgba(63,191,143,0.14)" : "rgba(224,96,85,0.14)",
                          color: v == null ? T.faint : v >= 0 ? T.up : T.down,
                        }}>{v == null ? "·" : fmtPct(v, 1)}</td>
                      );
                    })}
                    {KEYS.map((k, i) => (
                      <td key={k} style={{
                        padding: "6px 8px", textAlign: "right", fontWeight: 700,
                        borderLeft: i === 0 ? `1px solid ${T.line}` : "none",
                        color: g.anual[k] == null ? T.faint : g.anual[k] >= 0 ? T.up : T.down,
                      }}>{g.anual[k] == null ? "—" : fmtPct(g.anual[k], 1)}</td>
                    ))}
                    <td style={{ padding: "6px 8px", textAlign: "center", fontWeight: 700, color: g.best ? colColor[g.best] : T.faint }}>
                      {g.best ? colLabels[g.best] : "—"}
                    </td>
                  </tr>
                ))}
                <tr style={{ borderTop: `2px solid ${T.line}` }}>
                  <td style={{ padding: "8px 10px", fontWeight: 700, color: T.amber }}>TOTAL</td>
                  <td colSpan={12} style={{ padding: "8px 6px", textAlign: "right", color: T.faint, fontSize: 10.5 }}>acumulado {labelPeriodo} →</td>
                  {KEYS.map((k, i) => (
                    <td key={k} style={{
                      padding: "8px 8px", textAlign: "right", fontWeight: 700,
                      borderLeft: i === 0 ? `1px solid ${T.line}` : "none",
                      color: res.total[k] == null ? T.faint : res.total[k] >= 0 ? T.up : T.down,
                    }}>{res.total[k] == null ? "—" : fmtPct(res.total[k], 1)}</td>
                  ))}
                  <td style={{ padding: "8px 8px", textAlign: "center", fontWeight: 700, color: res.best ? colColor[res.best] : T.faint }}>
                    {res.best ? "★ " + colLabels[res.best] : "—"}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          {rodape}
        </>
      )}
    </section>
  );
}

/* ============================================================
   v28 — A LIQUIDEZ É PODADA NOS DIAS DE PICO

   A média simples dos 20 pregões deixava passar papel que não é
   líquido: bastavam alguns dias de volume anormal — notícia, pump,
   rebalanceamento de índice — para a média subir acima do piso
   exatamente na semana em que a estratégia ia escolher o papel.
   Medido na base de 27/08/2026: RCSL4 foi escolhido 9 noites com
   média de 43,9 MM tendo hoje 4,2 MM; PLPL3, 19 noites.

   Agora a conta descarta os 10% de pregões de MAIOR volume da
   janela (2 dos 20) antes de tirar a média. Sobra o volume dos dias
   normais, que é o que existe quando você precisa montar e desmontar
   a posição. A poda é só no topo: dia fraco continua contando, porque
   dia fraco é justamente o risco.
   ============================================================ */
export const PODA_LIQ = 0.10;

/* Liquidez de uma amostra de volumes diários. Devolve null quando a
   amostra é curta demais para dizer qualquer coisa (menos da metade
   da janela). */
export function liquidezDaAmostra(vals, janela = JANELA_LIQ) {
  const n = vals.length;
  if (n < Math.max(3, janela / 2)) return null;
  const v = vals.slice().sort((a, b) => a - b);
  const corta = Math.min(n - 1, Math.max(1, Math.floor(n * PODA_LIQ)));
  const usados = v.slice(0, n - corta);
  let soma = 0;
  for (const x of usados) soma += x;
  return soma / usados.length;
}

export function liquidezMedia(ds, ticker, ts, janela = JANELA_LIQ) {
  const arr = ds?.byTicker?.get(ticker);
  const dates = ds?.dates;
  if (!arr || arr.length === 0 || !dates || dates.length === 0) return null;
  let iCal = -1;
  for (let i = dates.length - 1; i >= 0; i--) if (dates[i] <= ts) { iCal = i; break; }
  if (iCal < 0) return null;
  const corte = dates[Math.max(0, iCal - janela + 1)];
  const vals = [];
  for (let i = arr.length - 1; i >= 0; i--) {
    if (arr[i].ts > ts) continue;
    if (arr[i].ts < corte) break;
    vals.push(arr[i].vol || 0);
  }
  return liquidezDaAmostra(vals, janela);
}

/* Série móvel da mesma conta, para quem percorre o calendário inteiro
   (backtests). Recebe o volume já alinhado ao eixo global, com NaN nos
   pregões em que o papel não negociou. Com a poda não dá mais para
   somar e subtrair a janela: cada dia refaz a amostra. */
function serieLiquidez(vol, janela = JANELA_LIQ) {
  const N = vol.length, out = new Float64Array(N).fill(NaN);
  for (let i = 0; i < N; i++) {
    const vals = [];
    for (let j = Math.max(0, i - janela + 1); j <= i; j++)
      if (!Number.isNaN(vol[j])) vals.push(vol[j]);
    const m = liquidezDaAmostra(vals, janela);
    if (m != null) out[i] = m;
  }
  return out;
}

/* Teto de compra por papel, pelo impacto máximo sobre o volume médio.
   v26 — passou a usar a janela única de liquidez (era 60 pregões). */
export function volumeMedio(ds, ticker, ts, n = JANELA_LIQ) {
  return liquidezMedia(ds, ticker, ts, n);
}

/* Migração dos itens salvos no v15/v16 para o modelo do v17. Sem perda: a
   quantidade antiga vira valor investido equivalente, o fechamento anterior
   vira preço de entrada e `fechamentoHoje` é descartado, porque ele nunca
   entrou em conta nenhuma — a venda é na abertura. */
export function migrarItensAcomp(lista) {
  if (!Array.isArray(lista)) return [];
  return lista.map((it) => {
    if (it.precoEntrada !== undefined) return it;           // já é v17
    const preco = it.fechAnt ?? null;
    const qtd = it.qtd ?? null;
    return {
      id: it.id,
      ticker: it.ticker,
      estrategiaId: it.estrategiaId,
      estrategiaNome: it.estrategiaNome,
      dataEnvio: it.dataEnvio,
      grupoId: it.grupoId ?? null,
      precoEntrada: preco,
      origemPreco: "provisorio",
      precoProvisorio: preco,
      valorInvestido: qtd > 0 && preco > 0 ? +(qtd * preco).toFixed(2) : null,
      abertura: it.aberturaHoje ?? null,
      origemAbertura: it.aberturaHoje != null ? "manual" : null,
    };
  });
}

/* ---------- persistência (window.storage), agrupada pela 1ª letra ---------- */
const KEY_PREFIX = "ovr3:g:";
function serializeGroup(store, letter) {
  const obj = {};
  for (const [ativo, m] of store) {
    if (ativo[0] !== letter) continue;
    obj[ativo] = Array.from(m.entries()).map(([ts, r]) =>
      [ts, r.abertura, r.maxima, r.minima, r.fech, r.vol, r.qtd ?? null]);
  }
  return JSON.stringify(obj);
}
function deserializeGroup(json, store) {
  const obj = JSON.parse(json);
  for (const ativo of Object.keys(obj)) {
    const m = new Map();
    for (const [ts, o, h, l, c, v, q] of obj[ativo]) {
      m.set(ts, { abertura: o, maxima: h, minima: l, fech: c, vol: v, qtd: q ?? null });
    }
    store.set(ativo, m);
  }
}
async function saveStore(store, letters) {
  const errs = [];
  for (const letter of letters) {
    try {
      await window.storage.set(KEY_PREFIX + letter, serializeGroup(store, letter));
    } catch (e) { errs.push(letter); }
  }
  return errs;
}
async function loadStore() {
  const store = new Map();
  try {
    const res = await window.storage.list(KEY_PREFIX);
    const keys = res?.keys || [];
    for (const k of keys) {
      try {
        const r = await window.storage.get(k);
        if (r?.value) deserializeGroup(r.value, store);
      } catch (e) { /* chave ausente */ }
    }
  } catch (e) { /* storage indisponível */ }
  return store;
}
async function clearStore() {
  try {
    const res = await window.storage.list(KEY_PREFIX);
    for (const k of (res?.keys || [])) {
      try { await window.storage.delete(k); } catch (e) {}
    }
  } catch (e) {}
}

/* Média aparada: descarta os `pct` maiores e os `pct` menores e tira a
   média do que sobra. Sempre corta pelo menos 1 de cada ponta quando há
   5 observações ou mais — é isso que impede um pregão isolado de
   sustentar o ranking inteiro. */
function mediaAparada(valores, pct = 0.10) {
  const n = valores.length;
  if (n === 0) return null;
  if (n < 5) return valores.reduce((a, b) => a + b, 0) / n;
  const ord = valores.slice().sort((a, b) => a - b);
  let k = Math.floor(n * pct);
  if (k === 0) k = 1;
  if (n - 2 * k < 1) k = Math.floor((n - 1) / 2);
  const miolo = ord.slice(k, n - k);
  return miolo.reduce((a, b) => a + b, 0) / miolo.length;
}


/* =====================================================================
   MOTOR DE BACKTEST — walk-forward, sem look-ahead
   =====================================================================
   Mecânica replicada dia a dia:
     1. No fechamento do pregão D, ordena os ativos usando SÓ os pregões
        até D (janela de `lbDays`), pelo critério da estratégia.
     2. Compra os `topN` primeiros, em peso igual.
     3. Realiza na abertura de D+1. O campo `over` de D+1 já é exatamente
        esse retorno (abertura de D+1 / fechamento de D − taxa).
   Nenhuma informação de D+1 entra na escolha, então não há look-ahead.

   CONTRIBUIÇÃO POR ATIVO
   A contribuição de cada ativo é somada já ponderada pelo capital
   acumulado até aquele dia:
        contrib[a] += (retorno_a / n_selecionados) * patrimônio_antes
   Com isso, a soma das contribuições de todos os ativos bate exatamente
   com o resultado composto final. Não é aproximação.
   ===================================================================== */
export function rodarBacktest(ds, opts) {
  const { tsIni, tsFim, lbDays, minVolMM, topN, criterio, benchTicker } = opts;
  const { dates, byTicker } = ds;

  /* v25 — a noite entra pela data da COMPRA (pregão D entre De e Até),
     igual ao motor das estratégias. Antes este motor contava pela venda:
     ficava uma noite defasado das outras curvas nas duas pontas, o que o
     recorte por mês escondia e o recorte por dia não esconde. A última
     compra ainda precisa de um pregão seguinte na base para vender. */
  const iIni = dates.findIndex((t) => t >= tsIni);
  let iFim = -1;
  for (let i = dates.length - 1; i >= 0; i--) if (dates[i] <= tsFim) { iFim = i; break; }
  const iUlt = Math.min(iFim, dates.length - 2);
  if (iIni < 0 || iFim < 0 || iUlt < iIni) {
    return { erro: "Período sem noite fechada." };
  }

  // índice global de datas -> posição
  const posDe = new Map(dates.map((t, i) => [t, i]));
  const N = dates.length;
  const minVol = minVolMM * 1e6;

  // alinha cada ativo ao índice global (NaN onde não houve pregão)
  const ativos = [];
  for (const [ativo, arr] of byTicker) {
    if (ativo === benchTicker || FORA_DO_UNIVERSO.has(ativo)) continue;
    const over = new Float64Array(N).fill(NaN);
    const vol = new Float64Array(N).fill(NaN);
    const varDia = new Float64Array(N).fill(NaN);
    const posRange = new Float64Array(N).fill(NaN);
    for (const r of arr) {
      const i = posDe.get(r.ts);
      if (i == null) continue;
      if (r.over != null) over[i] = r.over;
      if (r.varDia != null) varDia[i] = r.varDia;
      if (r.posRange != null) posRange[i] = r.posRange;
      vol[i] = r.vol;
    }
    /* v26 — liquidez pela janela única de 20 pregões, calculada uma vez por
       ativo. Antes a MÉDIA/APARADA/WIN media o volume na janela do cabeçalho
       (até 252 pregões) e só a REVERSÃO usava 20: dois universos operáveis
       dentro do mesmo motor. */
    ativos.push({ ativo, over, vol, varDia, posRange, liq: serieLiquidez(vol) });
  }

  const eqCurve = [];
  const contrib = new Map();     // ativo -> contribuição acumulada (em fração)
  const vezes = new Map();       // ativo -> quantas noites entrou
  const diario = [];             // { ts, ret, escolhidos:[...] }
  let eq = 1;

  const janelaMin = criterio === "reversao" ? 20 : lbDays;

  for (let i = Math.max(iIni, janelaMin); i <= iUlt; i++) {

    let escolhidos;

    if (criterio === "reversao") {
      /* Mesma regra do painel "Sinais de reversão": caiu 2% ou mais no dia
         e fechou dentro dos 15% mais baixos da variação do pregão. Pior
         queda entra primeiro. */
      const cand = [];
      for (const a of ativos) {
        if (Number.isNaN(a.varDia[i]) || Number.isNaN(a.posRange[i])) continue;
        if (a.varDia[i] > -0.02 || a.posRange[i] > 0.15) continue;
        if (!(a.liq[i] >= minVol)) continue;
        cand.push({ a, chave: -a.varDia[i] });
      }
      // Noite sem sinal é noite sem operação: o capital fica parado.
      if (cand.length === 0) continue;
      cand.sort((x, y) => y.chave - x.chave);
      escolhidos = cand.slice(0, topN);
    } else {
      const ini = i - lbDays + 1;
      const cand = [];
      for (const a of ativos) {
        if (!(a.liq[i] >= minVol)) continue;
        const vals = [];
        for (let j = ini; j <= i; j++) if (!Number.isNaN(a.over[j])) vals.push(a.over[j]);
        if (vals.length < 5) continue;
        let chave;
        if (criterio === "aparada") chave = mediaAparada(vals);
        else if (criterio === "win") chave = vals.filter((v) => v > 0).length / vals.length;
        else chave = vals.reduce((x, y) => x + y, 0) / vals.length;
        cand.push({ a, chave });
      }
      if (cand.length === 0) continue;
      cand.sort((x, y) => y.chave - x.chave);
      escolhidos = cand.slice(0, topN);
    }

    // ---- realiza na abertura do pregão seguinte ----
    const realizados = [];
    for (const c of escolhidos) {
      const v = c.a.over[i + 1];
      if (!Number.isNaN(v)) realizados.push({ ativo: c.a.ativo, r: v });
    }
    if (realizados.length === 0) continue;

    const peso = 1 / realizados.length;
    let retDia = 0;
    for (const x of realizados) {
      retDia += x.r * peso;
      contrib.set(x.ativo, (contrib.get(x.ativo) ?? 0) + x.r * peso);
      vezes.set(x.ativo, (vezes.get(x.ativo) ?? 0) + 1);
    }

    eq = eqPasso(OPERA, eq, retDia);
    /* v31 — `itens` viaja na curva para o recorte por período recompor a
       contribuição por ativo sem refazer o backtest. */
    eqCurve.push({
      ts: dates[i + 1], tsCompra: dates[i], ret: retDia, eq,
      itens: realizados.map((x) => ({ ativo: x.ativo, r: x.r })),
    });
    /* v26 — a lista de papéis vai junto: é o que permite auditar, noite a
       noite, que nenhuma escolha ficou abaixo do piso de liquidez. O comentário
       lá em cima já prometia `escolhidos` desde o começo; só não gravava. */
    diario.push({
      ts: dates[i + 1], tsCompra: dates[i], ret: retDia, n: realizados.length,
      escolhidos: realizados.map((x) => x.ativo),
    });
  }

  if (eqCurve.length === 0) return { erro: "Nenhuma noite operável no período." };

  const rets = eqCurve.map((r) => r.ret);
  const media = rets.reduce((a, b) => a + b, 0) / rets.length;
  const dp = Math.sqrt(rets.reduce((a, v) => a + (v - media) ** 2, 0) / (rets.length - 1 || 1));
  let peak = 1, mdd = 0;
  for (const r of eqCurve) { if (r.eq > peak) peak = r.eq; mdd = Math.min(mdd, ddPasso(OPERA, r.eq, peak)); }

  const total = eq - 1;
  const porAtivo = Array.from(contrib.entries())
    .map(([ativo, c]) => ({
      ativo, contrib: c, vezes: vezes.get(ativo) ?? 0,
      /* Participação só faz sentido sobre resultado positivo. Com total
         negativo ou perto de zero, contribuição/total vira número absurdo
         (ex.: +3% sobre um total de -1% daria -300%). Nesse caso fica null
         e a interface mostra só a contribuição em pontos percentuais. */
      share: total > 0.0001 ? c / total : null,
    }))
    .sort((a, b) => b.contrib - a.contrib);

  const noitesPossiveis = Math.max(0, iUlt - Math.max(iIni, janelaMin) + 1);

  return {
    curva: eqCurve, diario, porAtivo,
    /* v31 — janela em que esta estratégia PODERIA ter operado; o recorte usa
       isso para contar as noites sem sinal dentro do pedaço escolhido. */
    possivelDe: dates[Math.max(iIni, janelaMin)] ?? null,
    possivelAte: dates[iUlt] ?? null,
    stats: {
      total, media, dp, mdd, n: rets.length,
      noitesPossiveis, semOperar: noitesPossiveis - rets.length,
      posPct: rets.filter((v) => v > 0).length / rets.length,
      pior: Math.min(...rets), melhor: Math.max(...rets),
      nAtivos: porAtivo.length,
    },
  };
}


/* =====================================================================
   MOTOR DE ESTRATÉGIAS (v14)
   Indicadores técnicos + ranking cross-section + backtest próprio.
   Tudo é calculado com informação disponível ATÉ o fechamento do dia D
   e realizado na abertura de D+1. Nenhum indicador olha para o futuro.
   ===================================================================== */

/* Indicadores por ativo, alinhados ao índice global de pregões. */
export function computeIndicadores(ds) {
  const { dates, byTicker } = ds;
  const N = dates.length;
  const posDe = new Map(dates.map((t, i) => [t, i]));
  const ativos = [];

  for (const [ativo, arr] of byTicker) {
    if (FORA_DO_UNIVERSO.has(ativo)) continue;   // v35 — índice não é papel
    const C = new Float64Array(N).fill(NaN);   // fechamento
    /* v21 — ABERTURA de verdade. Antes o pack só guardava o fechamento, e o
       preço de venda mostrado na aba OPERAR era RECONSTRUÍDO a partir do
       retorno líquido (preco * (1 + over)). Como o `over` já vem com a taxa
       descontada, aquele número era a abertura MENOS a taxa por ação — não
       batia com o print do leilão. Agora a abertura é levada como dado. */
    const A = new Float64Array(N).fill(NaN);   // abertura
    const Hi = new Float64Array(N).fill(NaN);
    const Lo = new Float64Array(N).fill(NaN);
    const V = new Float64Array(N).fill(NaN);   // volume financeiro
    const over = new Float64Array(N).fill(NaN);
    const varDia = new Float64Array(N).fill(NaN);
    const ibs = new Float64Array(N).fill(NaN);

    for (const r of arr) {
      const i = posDe.get(r.ts);
      if (i == null) continue;
      C[i] = r.fech; Hi[i] = r.maxima; Lo[i] = r.minima; V[i] = r.vol;
      if (r.abertura > 0) A[i] = r.abertura;
      if (r.over != null) over[i] = r.over;
      if (r.varDia != null) varDia[i] = r.varDia;
      if (r.posRange != null) ibs[i] = r.posRange;
    }

    /* Eventos corporativos (split, grupamento, bonificação) criam gaps
       falsos de dezenas de %. Sem filtrar, o backtest fica fantasioso.
       Regra: gap acima de 12% cujo NÍVEL de preço se desloca junto é
       evento, não oportunidade — a noite inteira é descartada. */
    for (let i = 1; i < N; i++) {
      if (Number.isNaN(over[i])) continue;
      if (Math.abs(over[i]) <= 0.12) continue;
      const antes = medianaJanela(C, i - 5, i - 1);
      const depois = medianaJanela(C, i, i + 4);
      const razaoNivel = antes > 0 ? depois / antes : NaN;
      const razaoGap = 1 + over[i];
      const evento = Number.isFinite(razaoNivel) &&
        Math.abs(razaoNivel / razaoGap - 1) < 0.15;
      if (evento || Math.abs(over[i]) > 0.20) { over[i] = NaN; varDia[i] = NaN; }
    }

    /* =================================================================
       v23 — TRÊS INFORMAÇÕES QUE A BASE JÁ TINHA E O MOTOR NÃO USAVA
       =================================================================
       1. quedaDoTopo = fechamento / MÁXIMA do dia − 1. Sempre ≤ 0. Mede
          quanto o papel devolveu do melhor momento do pregão. É primo do
          IBS, mas não é a mesma coisa: o IBS divide pela faixa inteira,
          então um papel de faixa estreita e um de faixa larga podem ter
          o mesmo IBS com quedas do topo muito diferentes.
       2. intradia = fechamento / ABERTURA do dia − 1. O que aconteceu
          DENTRO do pregão, separado do gap da madrugada. A abertura já
          estava no pack desde a v21, mas só era usada para mostrar preço.
       3. tugWar = ganho médio das noites (60) − perda média dos dias (20).
          É o "cabo de guerra" entre quem compra no fechamento e quem
          vende durante o pregão. Papel que sobe de madrugada e devolve de
          dia tem tugWar alto — e é justamente o que interessa para quem
          só carrega a noite.
       ================================================================= */
    const qTopo = new Float64Array(N).fill(NaN);
    const intra = new Float64Array(N).fill(NaN);
    for (let i = 0; i < N; i++) {
      if (Hi[i] > 0 && !Number.isNaN(C[i])) qTopo[i] = C[i] / Hi[i] - 1;
      if (A[i] > 0 && !Number.isNaN(C[i])) intra[i] = C[i] / A[i] - 1;
    }
    const intraM20 = mediaMovel(intra, 20);
    const ovM60 = mediaMovel(over, 60);
    const tug = new Float64Array(N).fill(NaN);
    for (let i = 0; i < N; i++)
      if (!Number.isNaN(ovM60[i]) && !Number.isNaN(intraM20[i])) tug[i] = ovM60[i] - intraM20[i];

    const ind = {
      C, A, Hi, Lo, V, over, varDia, ibs,
      quedaDoTopo: qTopo,
      intradia: intra,
      intraMean20: intraM20,
      tugWar: tug,
      ret20: retornoJanela(C, 20),
      rsi14: rsiWilder(C, 14),
      rsi2: rsiWilder(C, 2),
      pos20: posicaoNoRange(Hi, Lo, C, 20),
      pos60: posicaoNoRange(Hi, Lo, C, 60),
      pctB: bollingerPctB(C, 20, 2),
      dma20: distanciaMedia(C, 20),
      dma200: distanciaMedia(C, 200),
      ret5: retornoJanela(C, 5),
      liq20: serieLiquidez(V, 20),
      ovWin60: taxaAcerto(over, 60),
      ovWin120: taxaAcerto(over, 120),
      ovMean60: ovM60,
      ovMean120: mediaMovel(over, 120),
      ovApar20: janelaAparada(over, 20),
      ovLast: over,
    };
    ativos.push({ ativo, ind });
  }

  /* Termômetro do mercado: fatia dos líquidos que caiu no dia e retorno
     médio deles. É o filtro de regime da estratégia de pânico. */
  const amplitude = new Float64Array(N).fill(NaN);
  const retMercado = new Float64Array(N).fill(NaN);
  for (let i = 0; i < N; i++) {
    let caiu = 0, n = 0, soma = 0;
    for (const a of ativos) {
      if (!(a.ind.liq20[i] > 5e6)) continue;
      const v = a.ind.varDia[i];
      if (Number.isNaN(v)) continue;
      n++; soma += v; if (v < 0) caiu++;
    }
    if (n >= 20) { amplitude[i] = caiu / n; retMercado[i] = soma / n; }
  }

  return { ativos, dates, N, amplitude, retMercado };
}

function medianaJanela(A, ini, fim) {
  const v = [];
  for (let i = Math.max(0, ini); i <= Math.min(A.length - 1, fim); i++)
    if (!Number.isNaN(A[i])) v.push(A[i]);
  if (v.length < 3) return NaN;
  v.sort((a, b) => a - b);
  return v[Math.floor(v.length / 2)];
}

function mediaMovel(A, w) {
  const N = A.length, out = new Float64Array(N).fill(NaN);
  for (let i = 0; i < N; i++) {
    let s = 0, n = 0;
    for (let j = Math.max(0, i - w + 1); j <= i; j++) if (!Number.isNaN(A[j])) { s += A[j]; n++; }
    if (n >= Math.max(3, w / 2)) out[i] = s / n;
  }
  return out;
}

/* Série móvel da média aparada, reaproveitando a mesma mediaAparada() que a
   aba HOJE usa no ranking — assim os dois lugares não podem divergir. */
function janelaAparada(A, w) {
  const N = A.length, out = new Float64Array(N).fill(NaN);
  for (let i = 0; i < N; i++) {
    const v = [];
    for (let j = Math.max(0, i - w + 1); j <= i; j++) if (!Number.isNaN(A[j])) v.push(A[j]);
    if (v.length < Math.max(6, w / 2)) continue;
    const m = mediaAparada(v, 0.10);
    if (m != null) out[i] = m;
  }
  return out;
}

function taxaAcerto(A, w) {
  const N = A.length, out = new Float64Array(N).fill(NaN);
  for (let i = 0; i < N; i++) {
    let pos = 0, n = 0;
    for (let j = Math.max(0, i - w + 1); j <= i; j++) if (!Number.isNaN(A[j])) { n++; if (A[j] > 0) pos++; }
    if (n >= Math.max(3, w / 2)) out[i] = pos / n;
  }
  return out;
}

/* RSI de Wilder. Período 14 é o clássico; 2 é o de Larry Connors. */
function rsiWilder(C, n) {
  const N = C.length, out = new Float64Array(N).fill(NaN);
  let au = NaN, ad = NaN, cont = 0;
  for (let i = 1; i < N; i++) {
    if (Number.isNaN(C[i]) || Number.isNaN(C[i - 1])) continue;
    const d = C[i] - C[i - 1];
    const up = d > 0 ? d : 0, dn = d < 0 ? -d : 0;
    if (Number.isNaN(au)) { au = up; ad = dn; cont = 1; }
    else { au = (au * (n - 1) + up) / n; ad = (ad * (n - 1) + dn) / n; cont++; }
    if (cont >= n) out[i] = ad > 0 ? 100 - 100 / (1 + au / ad) : 100;
  }
  return out;
}

/* Onde o fechamento está dentro da faixa de w pregões (0 = fundo). */
function posicaoNoRange(Hi, Lo, C, w) {
  const N = C.length, out = new Float64Array(N).fill(NaN);
  for (let i = 0; i < N; i++) {
    let hi = -Infinity, lo = Infinity, n = 0;
    for (let j = Math.max(0, i - w + 1); j <= i; j++) {
      if (Number.isNaN(Hi[j])) continue;
      if (Hi[j] > hi) hi = Hi[j];
      if (Lo[j] < lo) lo = Lo[j];
      n++;
    }
    if (n >= Math.max(5, w / 2) && hi > lo && !Number.isNaN(C[i])) out[i] = (C[i] - lo) / (hi - lo);
  }
  return out;
}

/* %B de Bollinger: 0 = na banda inferior, 1 = na superior. */
function bollingerPctB(C, w, k) {
  const N = C.length, out = new Float64Array(N).fill(NaN);
  for (let i = 0; i < N; i++) {
    const v = [];
    for (let j = Math.max(0, i - w + 1); j <= i; j++) if (!Number.isNaN(C[j])) v.push(C[j]);
    if (v.length < Math.max(5, w / 2) || Number.isNaN(C[i])) continue;
    const m = v.reduce((a, b) => a + b, 0) / v.length;
    const dp = Math.sqrt(v.reduce((a, x) => a + (x - m) ** 2, 0) / (v.length - 1 || 1));
    if (dp > 0) out[i] = (C[i] - (m - k * dp)) / (2 * k * dp);
  }
  return out;
}

function distanciaMedia(C, w) {
  const m = mediaMovel(C, w), N = C.length, out = new Float64Array(N).fill(NaN);
  for (let i = 0; i < N; i++) if (m[i] > 0 && !Number.isNaN(C[i])) out[i] = C[i] / m[i] - 1;
  return out;
}

function retornoJanela(C, w) {
  const N = C.length, out = new Float64Array(N).fill(NaN);
  for (let i = w; i < N; i++) if (C[i - w] > 0 && !Number.isNaN(C[i])) out[i] = C[i] / C[i - w] - 1;
  return out;
}

/* ---------- catálogo de estratégias ----------
   peso negativo não existe aqui: cada fator já entra com a orientação
   correta em ORIENTACAO. Peso = importância dentro do placar. */
const ORIENTACAO = {
  ibs: -1, rsi14: -1, rsi2: -1, pos20: -1, pos60: -1,
  dma20: -1, dma200: -1, pctB: -1, ret5: -1,
  ovWin60: +1, ovWin120: +1, ovMean60: +1, ovMean120: +1, ovLast: +1,
  ovApar20: +1, varDia: -1,
  /* v23 — fatores novos. quedaDoTopo e intradia são negativos por natureza
     (fechamento abaixo da máxima, fechamento abaixo da abertura): orientação
     −1 significa "quanto mais negativo, melhor a nota". ret20 é reversão de
     médio prazo, mesma lógica do ret5. tugWar entra positivo. */
  quedaDoTopo: -1, intradia: -1, intraMean20: -1, ret20: -1, tugWar: +1,
};

const ESTRATEGIAS = [
  {
    id: "reversao",
    nome: "Reversão Clássica",
    cor: "#C77DFF",
    resumo: "Caiu no dia e fechou colado na mínima.",
    explica: "Procura o papel que apanhou no pregão e terminou o dia no fundo da própria faixa, " +
      "com o RSI já em terreno vendido. A aposta é que parte do exagero volte na abertura seguinte.",
    familia: "REV", frescor: "vivo", perdaAtraso: 0.066,
    pesos: { ibs: 2, rsi14: 1, pos20: 1 },
    filtro: (x) => x.ibs <= 0.20 && x.rsi14 < 45,
  },
  {
    id: "fundorange",
    nome: "Fundo de Range",
    cor: "#4CC9F0",
    resumo: "Perto do piso dos últimos 3 meses.",
    explica: "Em vez de olhar só o dia, mede onde o preço está dentro da faixa de 60 pregões. " +
      "Pega o papel que está raspando o fundo do range e abaixo da média de 20 dias.",
    familia: "REV", frescor: "vivo", perdaAtraso: 0.059,
    pesos: { pos60: 2, ibs: 1, dma20: 1 },
    filtro: (x) => x.pos60 < 0.30 && x.ibs < 0.40,
  },
  {
    id: "premio",
    nome: "Prêmio Overnight",
    cor: "#80ED99",
    resumo: "Papéis que abrem em alta por hábito.",
    explica: "Não olha o dia de hoje: olha o histórico. Seleciona quem tem a maior frequência de " +
      "abrir acima do fechamento anterior nos últimos 120 pregões. É a família de sinal mais " +
      "diferente das outras — serve para diversificar.",
    familia: "PER", frescor: "tolera", perdaAtraso: 0.009,
    pesos: { ovWin120: 1, ovMean120: 1, ovWin60: 1 },
    filtro: (x) => x.ovWin120 > 0.50,
  },
  {
    id: "placar",
    nome: "Placar Geral",
    cor: "#FFB703",
    resumo: "Todos os indicadores somados.",
    explica: "Junta as duas famílias: quanto o papel apanhou (IBS, range, RSI) e quanto ele " +
      "costuma abrir em alta (histórico de gap). É a estratégia mais estável do conjunto porque " +
      "nenhum indicador isolado decide sozinho.",
    familia: "MIX", frescor: "vivo", perdaAtraso: 0.048,
    pesos: { ibs: 1, pos60: 1, rsi14: 1, ovWin120: 1, ovMean120: 1, ovLast: 1 },
    filtro: null,
  },
  {
    id: "panico",
    nome: "Pânico de Mercado",
    cor: "#FF6B6B",
    resumo: "Só dispara quando a bolsa inteira cai.",
    explica: "Fica quieta na maior parte do tempo. Só entra em dia de queda generalizada — mais de " +
      "60% dos papéis líquidos no vermelho — e aí compra os mais castigados. É a estratégia com " +
      "a melhor relação retorno/risco do conjunto, justamente por operar pouco.",
    familia: "REV", frescor: "vivo", perdaAtraso: 0.103,
    pesos: { ibs: 2, pos60: 1, rsi14: 1 },
    filtro: null,
    regime: (m) => m.amplitude > 0.60,
  },
  /* ---------------- v23: três estratégias novas ---------------- */
  {
    id: "teto",
    nome: "Longe da Máxima",
    cor: "#F15BB5",
    resumo: "Devolveu tudo o que tinha subido no dia.",
    explica: "Olha a MÁXIMA do pregão, não a mínima. Procura o papel que chegou a subir e " +
      "terminou o dia bem abaixo do próprio topo — a alta apareceu e não se sustentou. " +
      "Parte do que foi devolvido no fim do dia costuma voltar na abertura seguinte.",
    familia: "REV", frescor: "tolera", perdaAtraso: 0.025,
    pesos: { quedaDoTopo: 2, ibs: 1, pos20: 1 },
    filtro: null,
  },
  {
    id: "elastico",
    nome: "Elástico Longo",
    cor: "#8AC926",
    resumo: "Muito abaixo da média de 200 dias.",
    explica: "As outras reversões olham o dia ou o trimestre. Esta olha o ano: pega o papel " +
      "que está pelo menos 5% abaixo da média de 200 pregões e ainda vem caindo no mês. " +
      "É a estratégia mais estável do conjunto entre 2023 e 2026 — o resultado dela quase " +
      "não muda de um período para o outro.",
    familia: "LNG", frescor: "vivo", perdaAtraso: 0.064,
    pesos: { dma200: 2, ret20: 1, ibs: 1 },
    filtro: (x) => x.dma200 < -0.05,
  },
  {
    id: "tracao",
    nome: "Cabo de Guerra",
    cor: "#D4A373",
    resumo: "Ganha de madrugada e devolve de dia.",
    explica: "Compara o que o papel rende NA NOITE com o que ele perde DENTRO do pregão. " +
      "Quem tem esse descasamento — sobe na abertura, escorre durante o dia — é exatamente " +
      "o perfil que interessa a quem só carrega a noite. Não olha o pregão de hoje: é hábito, " +
      "como o Prêmio Overnight, mas usando também o lado de dentro do dia.",
    familia: "PER", frescor: "tolera", perdaAtraso: 0.003,
    pesos: { tugWar: 2, ovWin60: 1, intraMean20: 1 },
    filtro: (x) => x.tugWar > 0,
  },
];

/* v20 — ordem canônica das carteiras que a aba OPERAR sabe montar.
   As duas primeiras são combinadas (nascem do voto das outras); o resto é
   uma estratégia pura cada. Serve para o seletor da aba OPERAR não depender
   da ordem em que o objeto foi montado. */
/* =====================================================================
   v24 — MOTOR INTRADIÁRIO (Leilão de Abertura)
   =====================================================================
   Todo o resto do app opera UMA perna: compra no fechamento, vende na
   abertura. Esta opera a OUTRA: compra na abertura, vende no fechamento
   do mesmo dia. São trades independentes — a correlação medida entre as
   duas séries diárias, em 719 pregões, é −0,006.

   O que ela usa, e por quê:
     gap        = abertura de hoje / fechamento de ontem − 1.
                  É o fator mais forte que já apareceu neste projeto:
                  IC de 0,109 / 0,123 / 0,146 / 0,156 de 2023 a 2026 —
                  positivo e crescente nos quatro anos. Quem abre mais
                  fraco que os outros recupera durante o pregão.
     ovWin60    = frequência de gap positivo em 60 pregões, INVERTIDA.
                  O papel que não tem hábito de abrir em alta é o que
                  paga a perna do dia. É o espelho exato do Prêmio
                  Overnight, e sozinho leva o resultado de 0,191% para
                  0,266% por dia.

   O que ela NÃO usa: volume. Testado como nota, como filtro e até com o
   volume TOTAL do dia (que às 10h ninguém tem, então é teto otimista):
   em nenhuma das três formas ele melhorou a escolha. A única direção em
   que o volume aparece é a contrária — a reversão funciona MELHOR nos
   papéis de volume normal.

   LIMITE DE EXECUÇÃO — a parte que decide se isso funciona na prática.
   A margem histórica é 0,266% por dia com entrada no preço do leilão de
   abertura. Entrando 0,1% acima dele sobra 0,165%; 0,2% acima, 0,065%;
   0,3% acima, o resultado vira negativo. Ou seja: isto é um trade de
   LEILÃO, igual ao que ele já faz no fechamento. Perseguir preço depois
   das 10h destrói a estratégia. Por isso o painel mostra, ao vivo,
   quanto da margem já foi embora.
   ===================================================================== */
export const INTRA_MARGEM = 0.00266;      // ganho médio/dia medido no top 8
export const INTRA_TOPN = 8;

export const CARTEIRA_INTRA = {
  id: "intraday",
  nome: "Leilão de Abertura",
  cor: "#5AC8FA",
  resumo: "Compra na abertura quem abriu mais fraco que os outros; vende no fechamento.",
};

function postoPct(valores) {
  const pares = [];
  for (let j = 0; j < valores.length; j++)
    if (Number.isFinite(valores[j])) pares.push([j, valores[j]]);
  const out = new Array(valores.length).fill(NaN);
  if (pares.length < 10) return out;
  pares.sort((a, b) => a[1] - b[1]);
  for (let r = 0; r < pares.length; r++) out[pares[r][0]] = (r + 0.5) / pares.length;
  return out;
}

/* Recomendação intradiária do pregão de índice i.
   Regra anti-look-ahead: às 10h só se conhece indicador até o FECHAMENTO de
   i−1, mais a abertura de i. Por isso liquidez, preço e ovWin60 entram
   deslocados em um pregão. */
export function recomendacoesIntradia(pack, i, opts) {
  const { minVolMM, precoMin, topN = INTRA_TOPN, feePct = 0.046 } = opts || {};
  const fee = feePct / 100;
  if (i < 121) return { erro: "Pregão sem histórico suficiente." };
  const minVol = (minVolMM ?? 40) * 1e6;
  const pmin = precoMin ?? 1;

  const cand = [];
  for (let k = 0; k < pack.ativos.length; k++) {
    const ind = pack.ativos[k].ind;
    const fechAnt = ind.C[i - 1], abertura = ind.A[i];
    if (!(ind.liq20[i - 1] >= minVol)) continue;
    if (!(fechAnt >= pmin)) continue;
    if (!(abertura > 0) || !(fechAnt > 0)) continue;
    cand.push({
      k, ativo: pack.ativos[k].ativo, fechAnt, abertura,
      gap: abertura / fechAnt - 1,
      ovWin60: ind.ovWin60[i - 1],
      volMed: ind.liq20[i - 1],
      precoAgora: Number.isFinite(ind.C[i]) ? ind.C[i] : null,
    });
  }
  if (cand.length < 20) return { erro: "Poucos ativos com abertura válida hoje." };

  const pGap = postoPct(cand.map((c) => -c.gap));
  const pHab = postoPct(cand.map((c) => -c.ovWin60));
  for (let j = 0; j < cand.length; j++) {
    if (!Number.isFinite(pGap[j]) || !Number.isFinite(pHab[j])) { cand[j].placar = NaN; continue; }
    cand[j].placar = (2 * pGap[j] + pHab[j]) / 3;
  }
  const escolhidos = cand.filter((c) => Number.isFinite(c.placar))
    .sort((a, b) => b.placar - a.placar).slice(0, topN);

  for (const c of escolhidos) {
    c.jaAndou = c.precoAgora > 0 && c.abertura > 0 ? c.precoAgora / c.abertura - 1 : null;
    c.resultado = c.jaAndou != null ? c.jaAndou - fee : null;
  }
  const comPreco = escolhidos.filter((c) => c.jaAndou != null);
  const jaAndouMedio = comPreco.length
    ? comPreco.reduce((s, c) => s + c.jaAndou, 0) / comPreco.length : null;
  const resultado = comPreco.length ? {
    ret: comPreco.reduce((s, c) => s + c.resultado, 0) / comPreco.length,
    acertos: comPreco.filter((c) => c.resultado > 0).length,
    total: comPreco.length, parcial: comPreco.length < escolhidos.length,
  } : null;

  return {
    itens: escolhidos, nElegiveis: cand.length,
    gapMediano: escolhidos.length
      ? escolhidos.map((c) => c.gap).sort((a, b) => a - b)[Math.floor(escolhidos.length / 2)] : null,
    jaAndouMedio,
    margemRestante: jaAndouMedio != null ? INTRA_MARGEM - jaAndouMedio : INTRA_MARGEM,
    resultado,
  };
}

/* v32 — cor do MIX sem repetir: bem diferente do verde do MIX, para as
   duas curvas não se confundirem lado a lado no COMPARAR */
const COR_MIX_NR = "#E9FF70";
/* régua "sem termômetro" do COMPARAR: cinza-azulado, apagada de propósito
   para não competir com as séries que você segue */
const COR_MIX_NR_FIXO = "#8E9AAF";
const CARTEIRAS_OPERAR = ["mix", "mix_nr", "consenso", "intraday", ...ESTRATEGIAS.map((e) => e.id)];

/* =====================================================================
   v19 — GUIA DAS ESTRATÉGIAS
   =====================================================================
   Uma fonte única para as duas coisas: o balão do "?" ao lado de cada
   estratégia na legenda e a aba MANUAL. Antes a explicação estava
   espalhada em textos soltos dentro de cada painel, e itens como MIX,
   Consenso e Overnight padrão não tinham explicação nenhuma — só as
   cinco do motor de placar tinham `resumo`/`explica`.

   As chaves são exatamente os ids usados na legenda do backtest
   (ESTRAT, aba COMPARAR), para o "?" achar a ficha sem tradução no meio.
   ===================================================================== */
const GUIA_ESTRATEGIAS = {
  cesta_padrao: {
    nome: "Overnight padrão",
    cor: "#E8E8E8",
    grupo: "Referência",
    chaves: ["cesta fixa", "não escolhe nada", "régua de comparação"],
    linha: "Sua cesta manual de sempre, com os valores que você digitou. É a régua: estratégia que não bate isso não vale o trabalho.",
    pergunta: "Quanto eu teria feito comprando todo dia os mesmos papéis da minha cesta?",
    como: "Não escolhe nada. Usa a lista fixa montada na aba RESULTADOS (ativo + valor em R$), compra tudo no fechamento e vende na abertura. O peso de cada papel é o valor que você digitou — é a única série da lista que não usa peso igual.",
    janela: "Nenhuma. Não olha histórico para decidir, porque a lista já está decidida.",
    quantos: "Os que estiverem na cesta.",
    quandoPara: "Nas noites em que os papéis da cesta não têm gap calculável: feriado, papel sem pregão, ou noite descartada pelo filtro de evento corporativo.",
    naoConfunda: "É o único item da lista que não é uma estratégia. Todas as outras precisam ganhar dele para justificar a existência.",
  },

  media: {
    nome: "Escolha pela MÉDIA",
    cor: "#F0B347",
    grupo: "Motor de janela",
    chaves: ["média do gap", "usa a Janela de CONFIGURAÇÕES", "quem deu mais %"],
    linha: "Ordena pela média simples do gap dentro da janela. Quem deu mais porcentagem por noite, entra.",
    pergunta: "Nos últimos N pregões, qual papel deu o maior ganho MÉDIO por noite?",
    como: "Para cada papel, soma os retornos overnight dos pregões da janela e divide pela quantidade. Ordena do maior para o menor, compra os Top N em peso igual. Fora liquidez mínima, não filtra nada.",
    janela: "A “Janela (pregões)” de CONFIGURAÇÕES — padrão 10 pregões.",
    quantos: "Top N.",
    quandoPara: "Nunca. Sempre existe alguém no topo da lista.",
    naoConfunda: "Média é tamanho, não frequência. Um papel parado nove noites que disparou 4% numa única pode liderar essa lista sozinho — é esse buraco que a MÉDIA APARADA tapa. Contra o Prêmio Overnight, que também só olha histórico de gap: a MÉDIA responde “quem deu mais %” numa janela curta que VOCÊ escolhe (padrão 10 pregões, dez pregões é o humor das últimas duas semanas); o Prêmio responde “em quem dá para confiar” com janelas fixas de 120 e 60 pregões, que são o hábito de seis meses. Papel que abriu em alta quase toda noite ganhando 0,3% e toma um tombo grande de vez em quando tem Prêmio ótimo e MÉDIA ruim; papel parado duas semanas que abriu +5% numa noite tem MÉDIA ótima e Prêmio ruim. Nenhuma das duas está errada — elas ordenam por coisas diferentes. É também por isso que mexer na “Janela (pregões)” de CONFIGURAÇÕES reordena esta lista e não move o Prêmio um milímetro.",
  },

  aparada: {
    nome: "Escolha pela MÉDIA APARADA",
    cor: "#4CC9F0",
    grupo: "Motor de janela",
    chaves: ["a MÉDIA sem os extremos", "corta as pontas", "tira a sorte da conta"],
    linha: "Idêntica à MÉDIA, só que joga fora as melhores e as piores noites antes de tirar a média.",
    pergunta: "Descontando sorte e azar, quem continua bom?",
    como: "Mesmo motor da MÉDIA, mesma janela, mesmo Top N. Muda só a conta: descarta os 10% maiores e os 10% menores retornos da janela — pelo menos 1 de cada ponta quando há 5 noites ou mais — e tira a média do miolo.",
    janela: "A mesma da MÉDIA — “Janela (pregões)” de CONFIGURAÇÕES.",
    quantos: "Top N.",
    quandoPara: "Nunca.",
    naoConfunda: "MÉDIA e APARADA respondem à MESMA pergunta com contas diferentes. Divergência grande entre as duas quer dizer que o resultado do papel está apoiado em poucas noites extremas — na tabela de ranking isso aparece marcado com ⚠. Entre as três que só olham histórico de gap, ela fica no meio: é a MÉDIA sem a noite de sorte, e continua medindo TAMANHO — quem mede frequência é o Prêmio Overnight, com janela fixa e nota em percentil.",
  },

  reversao: {
    nome: "Queda Forte no Fundo",
    cor: "#C77DFF",
    grupo: "Motor de janela",
    chaves: ["regra fixa", "caiu 2%+ hoje", "fechou colado na mínima", "às vezes não opera"],
    linha: "Regra dura, sem nota: caiu 2% ou mais no dia e fechou nos 15% mais baixos da faixa do pregão.",
    pergunta: "Quem apanhou feio HOJE e terminou o dia no chão?",
    como: "Não é ranking relativo, é aprovado ou reprovado. O papel precisa ter caído 2% ou mais no dia E ter fechado dentro dos 15% mais baixos entre a mínima e a máxima daquele pregão. Quem passa, entra — a pior queda primeiro, até completar o Top N.",
    janela: "Nenhuma para o sinal, que é do próprio pregão. Só o volume médio usa 20 pregões.",
    quantos: "Até Top N. Pode vir menos, pode vir nenhum.",
    quandoPara: "Em dia calmo ninguém cumpre as duas condições. Nessas noites o capital fica parado — é o que a coluna SEM SINAL conta.",
    naoConfunda: "É a reversão em forma de regra fixa. A Reversão Clássica faz a mesma aposta com régua diferente: esta é ABSOLUTA (caiu 2% e fechou nos 15% mais baixos do dia — passou ou não passou), a Clássica é RELATIVA (entre os que apanharam, ordena do que apanhou mais para o que apanhou menos). Isso muda o comportamento nos dois extremos: em pregão de queda geral esta aprova gente demais e o Top N vira sorteio, enquanto a Clássica continua entregando os dez piores; em pregão calmo esta não aprova ninguém e fica fora da noite, enquanto a Clássica sempre tem um “menos pior” para escolher.",
  },

  n_reversao: {
    nome: "Reversão Clássica",
    cor: "#C77DFF",
    grupo: "Motor de placar · família REVERSÃO",
    chaves: ["apanhou hoje", "fechou no fundo do dia", "RSI vendido", "nota relativa"],
    linha: "Mesma aposta da Queda Forte no Fundo, mas por nota: quanto mais no fundo do próprio dia e mais sobrevendido, maior a nota.",
    pergunta: "Entre os que apanharam hoje, quem apanhou MAIS que os outros?",
    como: "Exige IBS ≤ 0,20 (fechou no quinto inferior da faixa do dia) e RSI(14) abaixo de 45. Entre os aprovados, dá nota juntando IBS (peso 2), RSI(14) (peso 1) e posição na faixa de 20 pregões (peso 1). Cada indicador vira percentil do dia antes de somar — é isso que permite somar RSI com posição de range, que são escalas incompatíveis.",
    janela: "IBS é do dia, RSI usa 14 pregões, a faixa usa 20. Nenhuma usa a “Janela (pregões)” de CONFIGURAÇÕES.",
    quantos: "Top N entre os aprovados.",
    quandoPara: "Quando ninguém passa no filtro de IBS e RSI.",
    naoConfunda: "Contra a Queda Forte no Fundo: aquela pergunta “caiu 2%?” em número absoluto; esta pergunta “caiu mais que os outros?” em posição relativa. Em pregão de queda geral a Queda Forte no Fundo aprova meio mercado e o Top N dela vira sorteio; esta continua entregando só os dez piores. Em pregão calmo é o contrário: a Queda Forte no Fundo fica fora da noite e esta sempre acha um “menos pior”. Contra as outras duas escalas de reversão do app: esta olha o DIA, o Fundo de Range olha o TRIMESTRE e o Elástico Longo olha o ANO.",
  },

  n_fundorange: {
    nome: "Fundo de Range",
    cor: "#4CC9F0",
    grupo: "Motor de placar · família REVERSÃO",
    chaves: ["piso de 3 meses", "não é o dia, é o trimestre", "abaixo da média de 20"],
    linha: "Mede onde o preço está dentro da faixa de 60 pregões e pega quem está raspando o fundo.",
    pergunta: "Quem está no piso dos últimos três meses?",
    como: "Filtra por posição na faixa de 60 pregões abaixo de 0,30 e IBS abaixo de 0,40. Nota = posição na faixa de 60 (peso 2) + IBS (peso 1) + distância da média de 20 dias (peso 1).",
    janela: "60 pregões para a faixa, 20 para a média. Fixas.",
    quantos: "Top N entre os aprovados.",
    quandoPara: "Quando ninguém está ao mesmo tempo no fundo do trimestre e no fundo do dia.",
    naoConfunda: "A Reversão Clássica olha o DIA; esta olha o TRIMESTRE. Um papel pode ter subido hoje e ainda estar no fundo da faixa de 60 pregões.",
  },

  n_premio: {
    nome: "Prêmio Overnight",
    cor: "#80ED99",
    grupo: "Motor de placar · família HÁBITO",
    chaves: ["hábito, não estado", "frequência de abrir em alta", "120 pregões", "não olha o dia de hoje"],
    linha: "Ignora o pregão de hoje. Procura quem tem o costume de abrir acima do fechamento anterior.",
    pergunta: "Quem abre em alta com mais FREQUÊNCIA nas últimas 120 noites?",
    como: "Filtra: precisa ter aberto em alta em mais de 50% das últimas 120 noites. Nota = frequência de acerto em 120 (peso 1) + gap médio em 120 (peso 1) + frequência de acerto em 60 (peso 1). Dois dos três fatores são frequência, não tamanho.",
    janela: "120 e 60 pregões, fixas. Mexer no controle “Janela” não move esta curva.",
    quantos: "Top N entre os aprovados.",
    quandoPara: "Quase nunca. Hábito não muda de um dia para o outro.",
    naoConfunda: "É a única estratégia da família HÁBITO — e é por isso que ela é indispensável para o Consenso Cruzado, que só aceita papel confirmado pelas duas famílias. Contra a MÉDIA e a MÉDIA APARADA, que também só olham histórico de gap e nada do pregão de hoje: as duas rodam no motor de janela, com a janela do controle (padrão 10 pregões), conta em número absoluto e nenhum filtro além da liquidez; este roda no motor de placar, com janelas FIXAS de 120 e 60 pregões, nota em percentil do dia e um filtro de entrada real — precisa ter aberto em alta em mais de 50% das últimas 120 noites. E ordena por FREQUÊNCIA (dois dos três fatores são taxa de acerto), não por tamanho do gap. Consequência prática: mexer no controle “Janela” move a MÉDIA e a APARADA e não mexe nesta curva. Não é defeito do controle.",
  },

  n_placar: {
    nome: "Placar Geral",
    cor: "#FFB703",
    grupo: "Motor de placar · terceira família",
    chaves: ["6 indicadores somados", "sem filtro nenhum", "uma nota só"],
    linha: "Uma nota só, feita de seis indicadores: quanto o papel apanhou mais quanto ele costuma abrir em alta.",
    pergunta: "Somando tudo que eu sei sobre o papel, quem tem a melhor nota hoje?",
    como: "Não tem filtro de entrada: todo papel líquido acima do preço mínimo entra na conta. Nota = IBS + posição na faixa de 60 + RSI(14) + frequência de gap em 120 + gap médio em 120 + gap de hoje, todos com peso 1 e todos convertidos em percentil do dia.",
    janela: "Cada indicador tem a sua (14, 60 e 120 pregões). Fixas.",
    quantos: "Top N.",
    quandoPara: "Nunca. Sem filtro, não há como reprovar ninguém.",
    naoConfunda: "Não é o MIX, e a confusão é justa — os dois “juntam tudo”, só que em níveis diferentes. Esta soma INDICADORES numa nota só; o MIX soma VOTOS DE ESTRATÉGIAS. Esta é uma estratégia igual às outras (e é um dos votantes do MIX); o MIX é o resultado das estratégias juntas. Aqui o universo é todo papel líquido acima do preço mínimo, sem filtro de entrada, e ninguém é reprovado; no MIX só existe papel que alguma estratégia já aprovou. Aqui os filtros e o regime de mercado são ignorados — em dia de pânico e em dia calmo a conta é a mesma; o MIX herda todos os filtros de quem votou. Aqui são Top N papéis e o desempate é a nota mais alta; no MIX o número de papéis vem do termômetro e a ordem é confirmação pelas duas famílias, depois votos, depois nota. A imagem que resolve: este é um juiz só, dando uma nota olhando todos os critérios de uma vez; o MIX é o júri. Na prática eles discordam assim: papel mediano em tudo, sem nada de errado, lidera esta lista e não entra no MIX, porque nenhuma estratégia individual o aprovou; papel com três votos mas um indicador péssimo entra no MIX e some desta lista, porque a nota afunda na média.",
  },

  n_panico: {
    nome: "Pânico de Mercado",
    cor: "#FF6B6B",
    grupo: "Motor de placar · família REVERSÃO",
    chaves: ["só em dia de queda geral", "+60% do mercado no vermelho", "dorme o resto do tempo"],
    linha: "Filtro de regime: só entra quando mais de 60% dos papéis líquidos fecharam em queda.",
    pergunta: "O mercado inteiro apanhou hoje? Então quem apanhou mais?",
    como: "Antes de olhar papel nenhum, checa o termômetro do pregão. Se menos de 60% dos líquidos caíram, ela não opera — ponto final. Se passou, dá nota por IBS (peso 2) + posição na faixa de 60 (peso 1) + RSI(14) (peso 1) e compra os Top N.",
    janela: "O dia, mais 14 e 60 pregões nos indicadores.",
    quantos: "Top N, nas noites em que dispara.",
    quandoPara: "Na maior parte do tempo. É a que menos opera e a de melhor relação retorno/risco justamente por isso — a coluna COBERTURA mostra em que fatia das noites ela apareceu.",
    naoConfunda: "Não é “a Reversão Clássica com filtro”. Os indicadores são quase os mesmos, mas o gatilho é o MERCADO, não o papel. Em dia normal ela some da lista e a curva dela fica reta no gráfico — isso é o comportamento correto, não defeito.",
  },

  n_teto: {
    nome: "Longe da Máxima",
    cor: "#F15BB5",
    grupo: "Motor de placar · família REVERSÃO",
    chaves: ["máxima do dia", "devolveu a alta", "topo perdido"],
    linha: "Única estratégia que mede a distância entre o fechamento e a MÁXIMA do pregão.",
    pergunta: "Quem chegou a subir hoje e terminou o dia longe do próprio topo?",
    como: "Calcula fechamento ÷ máxima do dia − 1 (sempre negativo) e dá nota a quem devolveu mais: peso 2 nesse indicador, peso 1 no IBS e peso 1 na posição na faixa de 20 pregões. Sem filtro de entrada — ela sempre tem lista.",
    janela: "A máxima e o IBS são do dia; a faixa usa 20 pregões. Não obedece o controle “Janela”.",
    quantos: "Top N.",
    quandoPara: "Nunca — opera em 100% das noites com universo válido.",
    naoConfunda: "Parece o IBS e não é. O IBS divide pela faixa inteira do dia, então um papel de faixa estreita pode marcar IBS baixo tendo devolvido quase nada; este mede a queda em percentual do preço. Nos testes de 2023–2026 os dois escolhem o mesmo papel em cerca de metade das noites — na outra metade, discordam.",
  },

  n_elastico: {
    nome: "Elástico Longo",
    cor: "#8AC926",
    grupo: "Motor de placar · família LONGO PRAZO",
    chaves: ["média de 200 dias", "esticado para baixo", "reversão lenta"],
    linha: "A única que olha o ano inteiro: papel abaixo da média de 200 pregões e ainda caindo no mês.",
    pergunta: "Quem está esticado para baixo em relação à própria média longa?",
    como: "Exige fechamento pelo menos 5% abaixo da média de 200 pregões. Entre os aprovados, nota = distância da média de 200 (peso 2) + retorno de 20 pregões (peso 1) + IBS (peso 1).",
    janela: "200 pregões para a média, 20 para o retorno. Fixas.",
    quantos: "Top N entre os aprovados.",
    quandoPara: "Em mercado de alta ampla e prolongada, quando quase nada está abaixo da média longa.",
    naoConfunda: "É a terceira escala de reversão do app: a Clássica olha o DIA, o Fundo de Range olha o TRIMESTRE, esta olha o ANO. Por isso ela sobrevive a período em que as outras patinam — foi a mais estável entre 2023 e 2026 nos testes.",
  },

  n_tracao: {
    nome: "Cabo de Guerra",
    cor: "#D4A373",
    grupo: "Motor de placar · família PRÊMIO",
    chaves: ["noite ganha, dia devolve", "hábito do papel", "não olha o pregão de hoje"],
    linha: "Mede o descasamento entre o que o papel rende na noite e o que ele perde dentro do pregão.",
    pergunta: "Quem tem o hábito de abrir em alta e escorrer durante o dia?",
    como: "Calcula ganho médio das últimas 60 noites menos o retorno médio abertura→fechamento dos últimos 20 pregões. Só entra quem tem essa conta positiva. Nota = essa diferença (peso 2) + frequência de gap positivo em 60 pregões (peso 1) + retorno médio de dia (peso 1, invertido).",
    janela: "60 pregões para a noite, 20 para o dia. Fixas.",
    quantos: "Top N entre os aprovados.",
    quandoPara: "Quando nenhum papel líquido tem a conta positiva — raro.",
    naoConfunda: "É prima do Prêmio Overnight, mas não igual: o Prêmio só conta quantas vezes o papel abriu em alta; esta desconta o que ele devolve durante o pregão. Nos testes rendeu mais que o Prêmio, mas com correlação mais alta com o resto do grupo — o Prêmio continua sendo o item que menos anda junto com os outros, e é por isso que ele fica.",
  },

  n_intraday: {
    nome: "Leilão de Abertura",
    cor: "#5AC8FA",
    grupo: "Motor intradiário · a outra perna do dia",
    chaves: ["compra na abertura", "vende no fechamento", "não é overnight", "trade de leilão"],
    linha: "A única estratégia do app que opera o DIA em vez da NOITE: entra no leilão de abertura e sai no de fechamento.",
    pergunta: "Entre os que abriram hoje, quem abriu mais fraco que os outros?",
    como: "Às 10h ordena os líquidos por dois números: o gap da abertura (peso 2, invertido — quanto pior a abertura, maior a nota) e a frequência de gap positivo em 60 pregões (peso 1, também invertido — papel que não costuma abrir em alta). Compra os 8 primeiros em peso igual no leilão de abertura e vende tudo no leilão de fechamento do mesmo dia.",
    janela: "O gap é de hoje; o hábito usa 60 pregões até ONTEM. Nenhum indicador de hoje além da abertura entra — às 10h não existe máxima, mínima, fechamento nem volume do dia.",
    quantos: "8. Com 5 rende mais (0,344%/dia) e com 20 rende menos (0,159%); 8 é onde a margem ainda aguenta erro de execução.",
    quandoPara: "Nunca — tem lista em 100% dos pregões. Em 11% dos dias os 'mais fracos' na verdade abriram em alta; nesses dias ela rendeu ainda mais (+0,43%/dia).",
    naoConfunda: "Não é o inverso do overnight, é o complemento. A correlação entre as duas séries diárias em 719 pregões é −0,006 — praticamente zero. Metade do capital em cada uma rendeu 0,239% por dia com Sharpe 5,03 e tombo máximo de 7,0%, contra 0,212% e Sharpe 3,74 do overnight sozinho. E cuidado com o mais importante: a margem é 0,266% por dia com entrada no PREÇO DO LEILÃO. Entrando 0,1% acima sobra 0,165%; 0,2% acima, 0,065%; 0,3% acima, ela fica negativa. É trade de leilão, não de tela.",
  },

  n_consenso: {
    nome: "Consenso Cruzado",
    cor: "#FFD166",
    grupo: "Combinação (não tem indicador próprio)",
    chaves: ["só o que as DUAS famílias apontam", "apanhou hoje + abre em alta sempre", "lista curta"],
    linha: "Fica só com os papéis apontados ao mesmo tempo por uma estratégia de reversão e pela de hábito.",
    pergunta: "Existe algum papel que apanhou hoje E que historicamente abre em alta?",
    como: "Roda as oito estratégias, junta os votos e descarta tudo que não tem voto das DUAS famílias — REVERSÃO (Reversão Clássica, Fundo de Range, Pânico, Longe da Máxima) e HÁBITO (Prêmio Overnight, Cabo de Guerra). O que sobra é ordenado por número de votos, até Top N no backtest e até os papéis dos dias normais do termômetro na aba OPERAR.",
    janela: "Herda as janelas de quem votou.",
    quantos: "Até Top N — costuma vir bem menos, às vezes zero.",
    quandoPara: "Sempre que nenhum papel é confirmado pelas duas famílias na mesma noite.",
    naoConfunda: "É o MIX em modo exigente: mesma matéria-prima (os votos), critério mais duro. Este só aceita papel com voto das duas famílias e para aí — se não tem cruzado, não opera, e por isso cobre uma fatia menor das noites. O MIX não exige a confirmação: põe os confirmados na frente, completa com os mais votados e fica com os primeiros. Compare pela coluna COBERTURA, não pelo resultado total: são números de quantidades diferentes de apostas.",
  },

  n_mix: {
    nome: "MIX · peso igual",
    cor: "#06D6A0",
    grupo: "Combinação (não tem indicador próprio)",
    chaves: ["votação das 8 estratégias", "confirmados na frente", "o termômetro decide quantos"],
    linha: "A carteira da noite: junta o que as estratégias apontaram e fica com os mais confirmados — mais papéis depois de dia de queda.",
    pergunta: "Se eu tivesse que montar UMA carteira com o que o app inteiro está dizendo, qual seria?",
    como: "Roda as oito estratégias e conta os votos de cada papel (cada uma vota nos seus primeiros — “Papéis por estratégia” em CONFIGURAÇÕES). Ordena assim: primeiro quem tem voto das duas famílias ao mesmo tempo (REVERSÃO e HÁBITO), depois quem tem mais votos, depois a melhor nota. Fica com os primeiros, peso igual.",
    janela: "Herda as janelas de quem votou.",
    quantos: "O TERMÔMETRO decide: 5 papéis quando mais da metade dos papéis líquidos caiu no dia, 3 nos outros dias (ajustável em CONFIGURAÇÕES). Depois de dia de queda os cinco primeiros costumam pagar (0,20% a 0,27% por noite); depois de dia de alta, só o primeiro passa de 0,1%.",
    quandoPara: "Só quando nenhuma estratégia apontou nada.",
    naoConfunda: "Não é o Placar Geral. O Placar soma INDICADORES numa nota e é uma estratégia como as outras — inclusive um dos votantes daqui; o MIX soma VOTOS. O Placar calcula sobre todo papel líquido, sem filtro e sem olhar o regime do mercado; o MIX só vê papel que alguma estratégia aprovou e herda todos os filtros dela (o Pânico só vota em dia de queda geral, o Prêmio só vota em quem abre em alta em mais de metade das noites). O Placar é um juiz só; o MIX é o júri. Contra o Consenso Cruzado: o Consenso fica só com os papéis que têm voto de REVERSÃO e de HÁBITO ao mesmo tempo e para aí; o MIX põe esses na frente e completa as vagas com os mais votados.",
  },

  n_mix_nr: {
    nome: "MIX sem repetir",
    cor: COR_MIX_NR,
    grupo: "Combinação (não tem indicador próprio)",
    chaves: ["mesma ordem do MIX", "não repete o papel da noite anterior", "a vaga vai para o próximo"],
    linha: "O MIX com uma regra a mais: papel comprado numa noite não pode ser comprado na noite seguinte.",
    pergunta: "Se eu não posso repetir o papel de ontem, qual é a carteira de hoje?",
    como: "Monta a mesma lista do MIX, na mesma ordem, com o mesmo número de papéis do termômetro. Antes de preencher as vagas, tira da lista os papéis da noite anterior; quem estava atrás sobe. Peso igual entre os escolhidos, como no MIX.",
    janela: "Herda as janelas de quem votou. A noite anterior é o pregão imediatamente antes da compra.",
    quantos: "O mesmo do MIX: o termômetro (5 em dia de queda, 3 nos demais, em CONFIGURAÇÕES).",
    quandoPara: "Só quando nenhuma estratégia apontou nada — ou quando, tirando os de ontem, a lista acaba. Noite sem compra zera a regra: no dia seguinte não há o que excluir.",
    naoConfunda: "No BACKTEST a noite anterior é a carteira que a própria estratégia teria montado ontem — é o alvo teórico, uma cadeia contínua desde o começo da base (por isso o resultado de uma noite não muda com o recorte De/Até). Na aba OPERAR a noite anterior é o que VOCÊ marcou em “acompanhar” no pregão anterior, em qualquer estratégia — é a sua entrada real, que nem sempre bate com a teórica porque a lista mexe entre a captura e o leilão. O Acompanhamento dia a dia segue a regra teórica, como o backtest.",
  },

  n_mix_nr_fixo: {
    nome: "MIX sem repetir · sem termômetro",
    cor: COR_MIX_NR_FIXO,
    grupo: "Régua (só para comparar)",
    chaves: ["mesmo MIX sem repetir", "número fixo de papéis", "mostra o que o termômetro acrescenta"],
    linha: "O MIX sem repetir levando sempre o número de papéis dos dias normais, mesmo depois de dia de queda. Serve de régua para ver o que o termômetro acrescenta.",
    pergunta: "Quanto o termômetro está rendendo a mais?",
    como: "Mesmo júri, mesma ordem e mesma regra de não repetir do MIX sem repetir. A única diferença: toda noite leva o número de “Papéis nos outros dias” de CONFIGURAÇÕES (3), sem subir para 5 depois de dia de queda.",
    janela: "Herda as janelas de quem votou.",
    quantos: "Sempre o número de “Papéis nos outros dias” (3).",
    quandoPara: "Só quando nenhuma estratégia apontou nada.",
    naoConfunda: "Não aparece no OPERAR: é régua, não carteira para seguir. No backtest de jun/2023 a set/2026 (R$ 10 mil por papel): sempre 3 papéis rendeu 0,159% por noite, R$ 47 por noite, tombo −10,5%; com o termômetro, 0,162%, R$ 70 por noite, tombo −8,0%. Quando não quiser mais ver, esconda em CONFIGURAÇÕES → Estratégias no COMPARAR.",
  },
};

/* ============================================================
   v29 — FONTES DO MÊS A MÊS
   Toda série de noites que o app sabe produzir pode virar matriz
   mensal. As três do motor de janela levam prefixo `j_` porque o id
   "reversao" já é da Reversão Clássica, do motor de placar — sem o
   prefixo, um quadro pediria uma e receberia a outra.
   ============================================================ */
const MM_JANELA = { j_media: "media", j_aparada: "aparada", j_reversao: "reversao" };
const MM_FONTES = {
  carteira: "Carteira (cesta manual)",
  mix: "MIX · peso igual",
  mix_nr: "MIX sem repetir",
  mix_nr_fixo: "MIX sem repetir · sem termômetro",
  consenso: "Consenso Cruzado",
  ...Object.fromEntries(ESTRATEGIAS.map((e) => [e.id, e.nome])),
  j_media: "Escolha pela MÉDIA",
  j_aparada: "Escolha pela MÉDIA APARADA",
  j_reversao: "Queda Forte no Fundo",
};
const MM_CORES = {
  carteira: "#E8E8E8", mix: "#06D6A0", mix_nr: COR_MIX_NR, mix_nr_fixo: COR_MIX_NR_FIXO, consenso: "#FFD166",
  ...Object.fromEntries(ESTRATEGIAS.map((e) => [e.id, e.cor])),
  j_media: "#F0B347", j_aparada: "#4CC9F0", j_reversao: "#C77DFF",
};
const MM_GUIA = {
  carteira: "cesta_padrao", mix: "n_mix", mix_nr: "n_mix_nr", mix_nr_fixo: "n_mix_nr_fixo", consenso: "n_consenso",
  ...Object.fromEntries(ESTRATEGIAS.map((e) => ["" + e.id, "n_" + e.id])),
  j_media: "media", j_aparada: "aparada", j_reversao: "reversao",
};

/* =====================================================================
   v19 — BOTÃO "?" COM BALÃO
   Abre só no clique, fecha no segundo clique, no Esc ou clicando fora.
   Sem hover: passar o mouse pela legenda abria caixa sem querer.
   Fica FORA do <label> do checkbox de propósito — dentro dele, clicar
   no "?" ligava e desligava a série do gráfico.
   ===================================================================== */
function AjudaEstrategia({ id, nomeExibido, cor, aoAbrirManual }) {
  const g = GUIA_ESTRATEGIAS[id];
  const [aberto, setAberto] = useState(false);
  const [lado, setLado] = useState("centro");
  const cx = useRef(null);

  useEffect(() => {
    if (!aberto) return;
    const fora = (e) => { if (cx.current && !cx.current.contains(e.target)) setAberto(false); };
    const esc = (e) => { if (e.key === "Escape") setAberto(false); };
    document.addEventListener("mousedown", fora);
    document.addEventListener("touchstart", fora);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", fora);
      document.removeEventListener("touchstart", fora);
      document.removeEventListener("keydown", esc);
    };
  }, [aberto]);

  if (!g) return null;

  /* Decide o alinhamento na hora de abrir: a legenda quebra em várias
     linhas e os itens da ponta direita jogavam o balão para fora da tela. */
  const alternar = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!aberto) {
      const L = 300;
      const r = cx.current ? cx.current.getBoundingClientRect() : null;
      const meio = r ? r.left + r.width / 2 : 0;
      const larguraTela = typeof window !== "undefined" ? window.innerWidth : 1200;
      const cabeCentrado = meio - L / 2 >= 12 && meio + L / 2 <= larguraTela - 12;
      /* "esq" ancora à esquerda e o balão cresce para a direita; "dir" faz o
         contrário. Quando não cabe centrado, vai para o lado com mais espaço. */
      if (cabeCentrado) setLado("centro");
      else if (larguraTela - meio >= meio) setLado("esq");
      else setLado("dir");
    }
    setAberto((v) => !v);
  };

  const posBalao =
    lado === "esq" ? { left: -6 } :
    lado === "dir" ? { right: -6 } :
    { left: "50%", transform: "translateX(-50%)" };

  return (
    <span ref={cx} style={{ position: "relative", display: "inline-flex", alignItems: "center" }}>
      <button type="button" onClick={alternar}
        aria-expanded={aberto}
        aria-label={`O que é ${nomeExibido || g.nome}`}
        style={{
          width: 17, height: 17, borderRadius: "50%", padding: 0,
          border: `1px solid ${aberto ? T.amber : T.line}`,
          background: aberto ? T.amberSoft : "transparent",
          color: aberto ? T.amber : T.faint,
          fontFamily: T.mono, fontSize: 11, fontWeight: 700, lineHeight: 1,
          cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center",
        }}>?</button>

      {aberto && (
        <div role="dialog" onClick={(e) => e.stopPropagation()}
          style={{
            position: "absolute", top: 26, ...posBalao,
            width: 300, maxWidth: "calc(100vw - 24px)", zIndex: 60,
            background: T.panelSoft, border: `1px solid ${T.line}`,
            borderLeft: `3px solid ${cor || g.cor}`, borderRadius: 9,
            padding: "11px 13px 12px", boxShadow: "0 10px 30px rgba(0,0,0,.55)",
            textAlign: "left", cursor: "default",
          }}>
          <div style={{ fontFamily: T.mono, fontSize: 10, letterSpacing: .8, color: T.faint, marginBottom: 6 }}>
            {g.grupo.toUpperCase()}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 8 }}>
            {g.chaves.map((k) => (
              <span key={k} style={{
                fontFamily: T.mono, fontSize: 10.5, padding: "2px 7px", borderRadius: 20,
                border: `1px solid ${T.line}`, color: T.text, background: T.panel,
              }}>{k}</span>
            ))}
          </div>
          <div style={{ fontSize: 12.5, lineHeight: 1.6, color: T.dim, fontWeight: 400 }}>{g.linha}</div>
          {aoAbrirManual && (
            <button type="button"
              onClick={(e) => { e.stopPropagation(); setAberto(false); aoAbrirManual(id); }}
              style={{
                marginTop: 10, background: "transparent", border: "none", padding: 0,
                color: T.amber, fontFamily: T.mono, fontSize: 11.5, cursor: "pointer",
              }}>
              explicação completa no MANUAL →
            </button>
          )}
        </div>
      )}
    </span>
  );
}

/* =====================================================================
   v24 — BLOCO DE ORDENS DA CARTEIRA INTRADIÁRIA
   =====================================================================
   Cartão próprio, porque a operação tem outra forma: entra na abertura e
   sai no fechamento do MESMO dia. O que este bloco existe para responder
   não é "quais papéis" — é "ainda vale entrar agora?". Por isso o número
   em destaque não é o retorno esperado, é a MARGEM QUE SOBROU depois do
   quanto o preço já andou desde o leilão de abertura.
   ===================================================================== */
function BlocoIntradia({ c, aoVivo, abrirManual }) {
  const vivo = !!aoVivo && aoVivo.estado === "REGULAR";
  const pp = (v, dec = 2) => (Number.isFinite(v) ? `${v >= 0 ? "+" : "−"}${numBR(Math.abs(v) * 100, dec)}%` : "—");
  const sobra = c.margemRestante;
  const corSobra = !Number.isFinite(sobra) ? T.dim : sobra > 0.0015 ? T.up : sobra > 0 ? T.amber : T.down;
  const Cel = ({ children, cor, forte }) => (
    <td style={{
      padding: "6px 10px", textAlign: "right", fontFamily: T.mono, fontSize: 12.5,
      color: cor || T.text, fontWeight: forte ? 650 : 400, whiteSpace: "nowrap",
    }}>{children}</td>
  );
  return (
    <section style={{
      background: T.panel, borderRadius: 10, padding: "14px 16px",
      border: `1px solid ${T.line}`, borderLeft: `3px solid ${c.cor}`,
    }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 15, fontWeight: 650, color: c.cor }}>{c.nome}</span>
          <AjudaEstrategia id={c.guia} nomeExibido={c.nome} cor={c.cor} aoAbrirManual={abrirManual} />
          <span style={{ fontSize: 11.5, color: T.faint }}>
            {vivo ? "pregão em andamento" : "último pregão da base"}
          </span>
        </div>
        <span style={{ fontFamily: T.mono, fontSize: 12, color: T.faint }}>
          {c.itens.length} papéis · entra na abertura, sai no fechamento
        </span>
      </div>

      {c.erro && <div style={{ fontSize: 12.5, color: T.dim, marginTop: 10 }}>{c.erro}</div>}

      {!c.erro && (
        <>
          {/* o número que decide: quanto da margem ainda existe */}
          <div style={{
            display: "flex", flexWrap: "wrap", gap: 26, marginTop: 12, padding: "11px 13px",
            background: T.panelSoft, borderRadius: 8, border: `1px solid ${T.line}`,
          }}>
            <div>
              <div style={{ fontSize: 10.5, color: T.faint, letterSpacing: .5 }}>MARGEM HISTÓRICA</div>
              <div style={{ fontFamily: T.mono, fontSize: 19, fontWeight: 700 }}>+0,27%</div>
              <div style={{ fontSize: 10.5, color: T.faint }}>por dia, no preço do leilão</div>
            </div>
            <div>
              <div style={{ fontSize: 10.5, color: T.faint, letterSpacing: .5 }}>JÁ ANDOU DESDE A ABERTURA</div>
              <div style={{ fontFamily: T.mono, fontSize: 19, fontWeight: 700, color: (c.jaAndouMedio ?? 0) > 0 ? T.down : T.up }}>
                {pp(c.jaAndouMedio)}
              </div>
              <div style={{ fontSize: 10.5, color: T.faint }}>média dos {c.itens.length} papéis</div>
            </div>
            <div>
              <div style={{ fontSize: 10.5, color: T.faint, letterSpacing: .5 }}>SOBRA PARA VOCÊ</div>
              <div style={{ fontFamily: T.mono, fontSize: 19, fontWeight: 700, color: corSobra }}>{pp(sobra)}</div>
              <div style={{ fontSize: 10.5, color: T.faint }}>margem menos o que já foi</div>
            </div>
            {c.resultado && (
              <div>
                <div style={{ fontSize: 10.5, color: T.faint, letterSpacing: .5 }}>
                  {vivo ? "RESULTADO ATÉ AGORA" : "RESULTADO DO DIA"}
                </div>
                <div style={{ fontFamily: T.mono, fontSize: 19, fontWeight: 700, color: c.resultado.ret >= 0 ? T.up : T.down }}>
                  {pp(c.resultado.ret)}
                </div>
                <div style={{ fontSize: 10.5, color: T.faint }}>
                  {c.resultado.acertos}/{c.resultado.total} no positivo
                </div>
              </div>
            )}
          </div>

          <div style={{
            marginTop: 11, fontSize: 12, lineHeight: 1.6,
            color: Number.isFinite(sobra) && sobra <= 0 ? T.down : T.dim,
          }}>
            {!Number.isFinite(sobra)
              ? "Sem cotação ao vivo não dá para saber quanto o preço já andou. Atualize a cotação antes de decidir."
              : sobra <= 0
                ? "A margem já foi embora. Nos testes, entrar 0,3% acima da abertura leva a estratégia para o negativo — hoje não vale mais montar esta carteira."
                : sobra < 0.0015
                  ? "Sobrou pouco. A estratégia continua positiva, mas com menos da metade da margem que ela tem no leilão."
                  : "Margem preservada. Este é o momento em que a estratégia entrega o que o teste mostrou."}
          </div>

          <div style={{ overflowX: "auto", marginTop: 12 }}>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 640 }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${T.line}` }}>
                  {["ATIVO", "FECH. ONTEM", "ABERTURA", "GAP", "AGORA", "JÁ ANDOU", "ABRE EM ALTA"].map((h, j) => (
                    <th key={h} style={{
                      padding: "6px 10px", fontSize: 10.5, letterSpacing: .5, color: T.faint,
                      textAlign: j === 0 ? "left" : "right", fontWeight: 500, whiteSpace: "nowrap",
                    }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {c.itens.map((it) => (
                  <tr key={it.ativo} style={{ borderBottom: `1px solid ${T.line}` }}>
                    <td style={{ padding: "6px 10px", fontFamily: T.mono, fontSize: 12.5, fontWeight: 650 }}>{it.ativo}</td>
                    <Cel cor={T.dim}>{fmtBRL(it.fechAnt, 2)}</Cel>
                    <Cel forte>{fmtBRL(it.abertura, 2)}</Cel>
                    <Cel cor={it.gap >= 0 ? T.up : T.down} forte>{pp(it.gap)}</Cel>
                    <Cel cor={T.dim}>{it.precoAgora > 0 ? fmtBRL(it.precoAgora, 2) : "—"}</Cel>
                    <Cel cor={it.jaAndou == null ? T.faint : it.jaAndou > 0 ? T.down : T.up}>{pp(it.jaAndou)}</Cel>
                    <Cel cor={T.dim}>{Number.isFinite(it.ovWin60) ? `${Math.round(it.ovWin60 * 100)}%` : "—"}</Cel>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={{ fontSize: 11.5, color: T.faint, marginTop: 11, lineHeight: 1.6 }}>
            A coluna <b>JÁ ANDOU</b> é o inimigo: cada 0,1% que o papel subiu desde a abertura
            sai direto da sua margem. Por isso a ordem tem que ir no leilão de abertura, do mesmo
            jeito que você já faz no fechamento — perseguir preço às 10h20 não funciona.
            <b> ABRE EM ALTA</b> é a frequência de gap positivo em 60 pregões: aqui, quanto MENOR,
            melhor — é o papel que não tem hábito de abrir em alta que paga a perna do dia.
            A saída é no leilão de fechamento, sem exceção.
          </div>
        </>
      )}
    </section>
  );
}

const FATORES_USADOS = Array.from(
  new Set(ESTRATEGIAS.flatMap((e) => Object.keys(e.pesos)))
);

/* Percentil cross-section do dia i: para cada fator, ranqueia os elegíveis
   e devolve um número de 0 a 1 já orientado (1 = melhor para o overnight).
   Sem isso não dá para somar RSI com taxa de acerto — são escalas diferentes. */
function percentisDoDia(pack, i, elegiveis) {
  const out = new Map();
  for (const f of FATORES_USADOS) {
    const sinal = ORIENTACAO[f] ?? 1;
    const pares = [];
    for (const k of elegiveis) {
      const v = pack.ativos[k].ind[f][i];
      if (Number.isFinite(v)) pares.push([k, v * sinal]);
    }
    if (pares.length < 10) { out.set(f, null); continue; }
    pares.sort((a, b) => a[1] - b[1]);
    const m = new Map();
    for (let r = 0; r < pares.length; r++) m.set(pares[r][0], (r + 0.5) / pares.length);
    out.set(f, m);
  }
  return out;
}

/* v26 — abaixo disto o percentil não diz nada: com 5 elegíveis, "estar no
   quarto superior" é ser um entre cinco. Era 20 fixo, o que apagava a aba
   inteira com piso alto; agora 8 é o mínimo para calcular, e a tela avisa
   quando o universo está apertado em vez de sumir com tudo. */
const MIN_ELEGIVEIS = 8;

function elegiveisDoDia(pack, i, minVol, precoMin) {
  const out = [];
  for (let k = 0; k < pack.ativos.length; k++) {
    const ind = pack.ativos[k].ind;
    if (!(ind.liq20[i] >= minVol)) continue;
    if (!(ind.C[i] >= precoMin)) continue;
    out.push(k);
  }
  return out;
}

/* Escolhas de uma estratégia no dia i. Devolve lista ordenada por placar. */
function escolhasDoDia(pack, i, est, pct, elegiveis, topN) {
  if (est.regime) {
    const m = { amplitude: pack.amplitude[i], retMercado: pack.retMercado[i] };
    if (!Number.isFinite(m.amplitude) || !est.regime(m)) return [];
    }
  const cand = [];
  for (const k of elegiveis) {
    const ind = pack.ativos[k].ind;
    if (est.filtro) {
      const x = {};
      for (const f of Object.keys(ORIENTACAO)) x[f] = ind[f] ? ind[f][i] : NaN;
      let ok = true;
      try { ok = est.filtro(x); } catch { ok = false; }
      if (!ok) continue;
    }
    let soma = 0, peso = 0, faltou = false;
    for (const [f, w] of Object.entries(est.pesos)) {
      const m = pct.get(f);
      const v = m ? m.get(k) : undefined;
      if (v == null) { faltou = true; break; }
      soma += w * v; peso += w;
    }
    if (faltou || peso === 0) continue;
    cand.push({ k, ativo: pack.ativos[k].ativo, placar: soma / peso, ind, i });
  }
  cand.sort((a, b) => b.placar - a.placar);
  return cand.slice(0, topN);
}

/* =====================================================================
   v35/v36 — TERMÔMETRO DO MIX
   =====================================================================
   TERMÔMETRO = quantos papéis a noite leva: `queda` quando mais de
   `limiar`% dos papéis líquidos fecharam em queda (a amplitude do app),
   `normal` nos outros dias. Depois de dia de queda os cinco primeiros da
   ordem do MIX rendem 0,20–0,27% por noite; depois de dia de alta só o
   primeiro passa de 0,1%. Mais capital nas noites que pagam mais.

   Backtest (base até 23/09/2026, 810 noites, piso 40 MM, sem repetir,
   líquido da taxa, R$ 10 mil por papel): sempre 3 papéis 0,159%/noite,
   R$ 47/noite, tombo −10,5%; termômetro 5/3 0,162%, R$ 70, tombo −8,0%.

   v36 — a "fila nova" da v35 (votos + propensão de reversão do papel)
   saiu: com todo o passado ela empatava com a ordem original (diferença
   −0,006 pp/noite, t −0,5) e só complicava a tela. Pesquisa e números em
   claude/analise-micro-2026-09-24.md e claude/checagem_fila_v35.py.
   ===================================================================== */
export const TERMOMETRO_PADRAO = { queda: 5, normal: 3, limiar: 50 };

/* Quantos papéis a noite i leva, pelo termômetro. Sem amplitude (poucos
   papéis líquidos no dia), vale o número dos dias normais. */
export function papeisDoDia(pack, i, termo) {
  const t = termo || TERMOMETRO_PADRAO;
  const amp = pack.amplitude[i];
  return Number.isFinite(amp) && amp > t.limiar / 100 ? t.queda : t.normal;
}

/* Monta a carteira MIX de uma noite: junta o que TODAS as estratégias
   apontaram, ordena (confirmação cruzada → nº de votos → melhor nota) e
   fica com os primeiros até o número de papéis da noite. Peso igual. */
function montarMix(votos, i, pack, { mixMax, excluir = null, pulados = null }) {
  const cands = Array.from(votos.entries()).map(([k, e]) => ({
    k, ativo: e.ativo, n: e.n,
    cruzado: e.familias.has("REV") && e.familias.has("PER"),
    melhorPlacar: e.melhorPlacar,
  }));
  /* confirmação cruzada primeiro, depois nº de votos, depois placar */
  cands.sort((a, b) =>
    (b.cruzado - a.cruzado) || (b.n - a.n) || (b.melhorPlacar - a.melhorPlacar));

  /* Peso igual entre os escolhidos. Quanto entra em cada papel é decisão
     do operador, não do app — aqui só sai a lista. */
  const carteira = [];
  for (const c of cands) {
    if (carteira.length >= mixMax) break;
    const ind = pack.ativos[c.k].ind;
    const preco = ind.C[i], volMed = ind.liq20[i];
    if (!(preco > 0) || !(volMed > 0)) continue;
    /* v32 — MIX sem repetir: papel da noite anterior não entra; a vaga vai
       para o próximo da mesma ordem. `pulados` guarda quem teria entrado. */
    if (excluir && excluir.has(c.ativo)) {
      if (pulados) pulados.push({ ...c, preco, volMed, pos: carteira.length + pulados.length + 1 });
      continue;
    }
    carteira.push({ ...c, preco, volMed });
  }
  return carteira;
}

/* =====================================================================
   v32 — MIX SEM REPETIR
   Mesmo júri e mesma ordem do MIX, com uma regra a mais: o papel que a
   carteira comprou na noite anterior não pode ser comprado de novo. A
   vaga vai para o próximo da ordem.

   A regra torna a carteira de cada noite dependente da noite anterior, e
   essa da anterior, e assim por diante. Para o resultado de uma noite não
   depender de onde o recorte começa, a cadeia é sempre a MESMA, montada
   a partir do primeiro pregão avaliável da base (índice 120), e guardada
   em cache por pack + parâmetros. Noite sem carteira zera a regra.
   v35/v36 — a cadeia guarda também o termômetro: cada noite pode ter 3 ou
   5 papéis, e só o que foi comprado de fato fica bloqueado no dia
   seguinte. A série "fixo" é a régua do COMPARAR: o mesmo MIX sem
   repetir, sempre com o número de papéis dos dias normais.
   ===================================================================== */
const CADEIA_NR = new WeakMap();
function chaveNR(o, cfg) {
  const t = cfg.termometro;
  return [o.minVolMM, o.precoMin, o.topN, t.queda, t.normal, t.limiar].join("|");
}
function cadeiaNR(pack, opts, cfg) {
  let porPack = CADEIA_NR.get(pack);
  if (!porPack) { porPack = new Map(); CADEIA_NR.set(pack, porPack); }
  const k = chaveNR(opts, cfg);
  let c = porPack.get(k);
  if (!c) { c = { ate: 119, escolhidos: new Map() }; porPack.set(k, c); }
  return c;
}
/* votos do dia, na mesma conta do backtest; null quando o dia não roda */
function votosDoDia(pack, i, minVol, precoMin, topN) {
  const eleg = elegiveisDoDia(pack, i, minVol, precoMin);
  if (eleg.length < MIN_ELEGIVEIS) return null;
  const pct = percentisDoDia(pack, i, eleg);
  const votos = new Map();
  for (const est of ESTRATEGIAS) {
    for (const c of escolhasDoDia(pack, i, est, pct, eleg, topN)) {
      const e = votos.get(c.k) ?? { n: 0, familias: new Set(), ativo: c.ativo, melhorPlacar: 0 };
      e.n++; e.familias.add(est.familia);
      if (c.placar > e.melhorPlacar) e.melhorPlacar = c.placar;
      votos.set(c.k, e);
    }
  }
  return votos;
}
/* Configuração de uma cadeia sem repetir. A série "principal" segue o
   termômetro de CONFIGURAÇÕES; a série "fixo" leva sempre o número de
   papéis dos dias normais (a régua "sem termômetro" do COMPARAR). */
function cfgCadeia(opts, serie = "principal") {
  const t = opts.termometro || TERMOMETRO_PADRAO;
  return {
    serie,
    termometro: serie === "fixo" ? { queda: t.normal, normal: t.normal, limiar: 100 } : t,
  };
}
/* Um passo da cadeia. Só grava quando é exatamente o próximo dia — assim
   quem recalcula um dia já guardado não bagunça nada. */
function passoNR(pack, i, votos, cad, cfg) {
  const ontem = cad.escolhidos.get(i - 1) ?? [];
  const pulados = [];
  const mixMax = papeisDoDia(pack, i, cfg.termometro);
  const carteira = votos && votos.size > 0
    ? montarMix(votos, i, pack, { mixMax, excluir: new Set(ontem), pulados })
    : [];
  if (cad.ate === i - 1) { cad.escolhidos.set(i, carteira.map((c) => c.ativo)); cad.ate = i; }
  return { carteira, pulados, ontem, mixMax };
}
function estenderCadeiaNR(pack, opts, ate, serie = "principal") {
  const cfg = cfgCadeia(opts, serie);
  const cad = cadeiaNR(pack, opts, cfg);
  const minVol = opts.minVolMM * 1e6;
  const fim = Math.min(ate, pack.N - 1);
  for (let i = cad.ate + 1; i <= fim; i++)
    passoNR(pack, i, votosDoDia(pack, i, minVol, opts.precoMin, opts.topN), cad, cfg);
  return cad;
}

/* Backtest de todas as estratégias de uma vez, no mesmo passeio pelas datas.
   Compra no fechamento de D, vende na abertura de D+1, peso igual.
   v35 — `termometro` ({queda, normal, limiar}) decide quantos papéis o MIX e
   o MIX sem repetir levam em cada noite; `mix_nr_fixo` é o MIX sem repetir
   sempre com o número de papéis dos dias normais (régua "sem termômetro"). */
export function backtestEstrategias(pack, opts) {
  const { minVolMM, precoMin, topN, tsIni, tsFim } = opts;
  const termometro = opts.termometro || { ...TERMOMETRO_PADRAO, ...(opts.mixMax ? { normal: opts.mixMax } : {}) };
  opts = { ...opts, termometro };
  const minVol = minVolMM * 1e6;
  const N = pack.N;
  /* v25 — `findIndex` devolvendo -1 (De depois do último pregão) virava
     Math.max(120, -1) = 120 e o teste rodava a base inteira. */
  const achou = pack.dates.findIndex((t) => t >= (tsIni ?? -Infinity));
  const iIni = Math.max(120, achou < 0 ? N : achou);
  let iFim = N - 2;
  if (tsFim != null) for (let i = N - 2; i >= 0; i--) if (pack.dates[i] <= tsFim) { iFim = i; break; }

  /* v18.2 — contrib em TODAS as estratégias, não só no MIX.
     O painel "resultado por papel" saía 0,00% em nove das dez estratégias
     porque só o MIX acumulava a contribuição; as outras guardavam apenas
     quantas noites cada papel apareceu. Faltava somar. */
  const novoAcum = () => ({ rets: [], ts: [], eq: 1, curva: [], vezes: new Map(), contrib: new Map() });
  const acum = new Map(ESTRATEGIAS.map((e) => [e.id, novoAcum()]));
  for (const id of ["consenso", "mix", "mix_nr", "mix_nr_fixo"]) acum.set(id, novoAcum());
  /* v32 — as cadeias sem repetir chegam prontas até a véspera do recorte
     (na base inteira não há véspera: começam no 120). */
  const cadNR = estenderCadeiaNR(pack, opts, iIni - 1, "principal");
  const cfgNR = cfgCadeia(opts, "principal");
  const cadFixo = estenderCadeiaNR(pack, opts, iIni - 1, "fixo");
  const cfgFixo = cfgCadeia(opts, "fixo");

  /* soma uma noite de carteira combinada no acumulador */
  const lancar = (id, i, cart, extra = {}) => {
    const rs = [];
    const A = acum.get(id);
    for (const c of cart) {
      const v = pack.ativos[c.k].ind.over[i + 1];
      if (!Number.isFinite(v)) continue;
      rs.push({ ativo: c.ativo, r: v });
      A.vezes.set(c.ativo, (A.vezes.get(c.ativo) ?? 0) + 1);
    }
    if (rs.length === 0) return;
    /* Peso igual: o acumulado supõe o mesmo valor em cada um dos
       papéis da lista, que é como a carteira é montada na prática. */
    const ret = rs.reduce((s, x) => s + x.r, 0) / rs.length;
    for (const x of rs)
      A.contrib.set(x.ativo, (A.contrib.get(x.ativo) ?? 0) + x.r / rs.length);
    A.eq = eqPasso(OPERA, A.eq, ret);
    A.rets.push(ret); A.ts.push(pack.dates[i + 1]);
    A.curva.push({
      ts: pack.dates[i + 1], tsCompra: pack.dates[i], ret, eq: A.eq, n: rs.length,
      itens: rs.map((x) => ({ ativo: x.ativo, r: x.r })), ...extra,
    });
  };

  for (let i = iIni; i <= iFim; i++) {
    const eleg = elegiveisDoDia(pack, i, minVol, precoMin);
    if (eleg.length < MIN_ELEGIVEIS) {
      passoNR(pack, i, null, cadNR, cfgNR);
      passoNR(pack, i, null, cadFixo, cfgFixo);
      continue;
    }
    const pct = percentisDoDia(pack, i, eleg);
    const votos = new Map();   // k -> { n, familias:Set }
    for (const est of ESTRATEGIAS) {
      const esc = escolhasDoDia(pack, i, est, pct, eleg, topN);
      for (const c of esc) {
        const e = votos.get(c.k) ?? { n: 0, familias: new Set(), ativo: c.ativo, melhorPlacar: 0 };
        e.n++; e.familias.add(est.familia);
        if (c.placar > e.melhorPlacar) e.melhorPlacar = c.placar;
        votos.set(c.k, e);
      }
      if (esc.length === 0) continue;
      const rs = [];
      for (const c of esc) {
        const v = pack.ativos[c.k].ind.over[i + 1];
        if (Number.isFinite(v)) rs.push({ ativo: c.ativo, r: v });
      }
      if (rs.length === 0) continue;
      const ret = rs.reduce((s, x) => s + x.r, 0) / rs.length;
      const A = acum.get(est.id);
      for (const x of rs) {
        A.vezes.set(x.ativo, (A.vezes.get(x.ativo) ?? 0) + 1);
        /* v22 — peso igual entre os escolhidos da noite, sem escalar pelo
           patrimônio: em base fixa toda noite entra com o mesmo capital, e a
           soma das contribuições fecha com o total da estratégia. */
        A.contrib.set(x.ativo, (A.contrib.get(x.ativo) ?? 0) + x.r / rs.length);
      }
      A.eq = eqPasso(OPERA, A.eq, ret);
      A.rets.push(ret); A.ts.push(pack.dates[i + 1]);
      A.curva.push({
        ts: pack.dates[i + 1], tsCompra: pack.dates[i], ret, eq: A.eq,
        itens: rs.map((x) => ({ ativo: x.ativo, r: x.r })),
      });
    }
    /* MIX: termômetro de CONFIGURAÇÕES, podendo repetir (referência teórica) */
    const papeis = papeisDoDia(pack, i, termometro);
    if (votos.size > 0)
      lancar("mix", i, montarMix(votos, i, pack, { mixMax: papeis }), { papeis });

    /* v32 — MIX sem repetir: mesma ordem do MIX, sem o que comprou ontem. */
    {
      const { carteira: cart, pulados } = passoNR(pack, i, votos, cadNR, cfgNR);
      lancar("mix_nr", i, cart, { papeis, pulados: pulados.map((c) => c.ativo) });
    }
    /* régua: o mesmo MIX sem repetir, sempre com os papéis dos dias normais */
    {
      const { carteira: cart } = passoNR(pack, i, votos, cadFixo, cfgFixo);
      lancar("mix_nr_fixo", i, cart);
    }

    /* Consenso cruzado: só o papel confirmado pelas DUAS famílias de sinal. */
    const cruz = Array.from(votos.entries())
      .filter(([, e]) => e.familias.has("REV") && e.familias.has("PER"))
      .sort((a, b) => b[1].n - a[1].n)
      .slice(0, topN);
    if (cruz.length > 0) {
      const rs = [];
      for (const [k, e] of cruz) {
        const v = pack.ativos[k].ind.over[i + 1];
        if (Number.isFinite(v)) rs.push({ ativo: e.ativo, r: v });
      }
      if (rs.length > 0) {
        const ret = rs.reduce((s, x) => s + x.r, 0) / rs.length;
        const A = acum.get("consenso");
        for (const x of rs) {
          A.vezes.set(x.ativo, (A.vezes.get(x.ativo) ?? 0) + 1);
          A.contrib.set(x.ativo, (A.contrib.get(x.ativo) ?? 0) + x.r / rs.length);
        }
        A.eq = eqPasso(OPERA, A.eq, ret);
        A.rets.push(ret); A.ts.push(pack.dates[i + 1]);
        A.curva.push({
          ts: pack.dates[i + 1], tsCompra: pack.dates[i], ret, eq: A.eq,
          itens: rs.map((x) => ({ ativo: x.ativo, r: x.r })),
        });
      }
    }
  }

  const saida = {};
  const noitesTotais = Math.max(1, iFim - iIni + 1);
  for (const est of [...ESTRATEGIAS, { id: "consenso" }, { id: "mix" }, { id: "mix_nr" }, { id: "mix_nr_fixo" }]) {
    const A = acum.get(est.id);
    /* v25 — o mínimo de 20 noites protege os cartões do SINAIS DO DIA de
       estatística de amostra minúscula. Quem chama decide; a tela avisa
       quando a amostra é curta. */
    const minN = Math.max(1, opts.minNoites ?? 20);
    if (A.rets.length < minN) {
      saida[est.id] = { erro: A.rets.length === 0 ? "Nenhuma noite no período." : `Só ${A.rets.length} noite(s) no período.` };
      continue;
    }
    const r = A.rets;
    const media = r.reduce((a, b) => a + b, 0) / r.length;
    const dp = Math.sqrt(r.reduce((a, v) => a + (v - media) ** 2, 0) / (r.length - 1 || 1));
    let peak = 1, mdd = 0;
    for (const p of A.curva) { if (p.eq > peak) peak = p.eq; mdd = Math.min(mdd, ddPasso(OPERA, p.eq, peak)); }
    const total = A.eq - 1;
    const porAtivo = Array.from(A.vezes.entries())
      .map(([ativo, vz]) => {
        const c = A.contrib?.get(ativo) ?? null;
        return { ativo, vezes: vz, contrib: c, share: c != null && total > 0.0001 ? c / total : null };
      })
      .sort((a, b) => (b.contrib ?? 0) - (a.contrib ?? 0) || b.vezes - a.vezes);
    saida[est.id] = {
      curva: A.curva, rets: r, ts: A.ts,
      possivelDe: pack.dates[iIni] ?? null,
      possivelAte: pack.dates[iFim] ?? null,
      media, dp, mdd, n: r.length,
      total,
      acerto: r.filter((v) => v > 0).length / r.length,
      pior: Math.min(...r), melhor: Math.max(...r),
      sharpe: dp > 0 ? (media / dp) * Math.sqrt(252) : null,
      cobertura: r.length / noitesTotais,
      nAtivos: A.vezes.size,
      porAtivo,
      /* espelho no formato do comparador antigo */
      stats: {
        total, media, dp, mdd, n: r.length,
        noitesPossiveis: noitesTotais, semOperar: noitesTotais - r.length,
        posPct: r.filter((v) => v > 0).length / r.length,
        pior: Math.min(...r), melhor: Math.max(...r), nAtivos: A.vezes.size,
      },
    };
  }
  /* correlação entre as estratégias, para saber quais realmente diversificam */
  saida.__correl = correlEntreEstrategias(saida);
  return saida;
}

function correlEntreEstrategias(res) {
  const ids = ESTRATEGIAS.map((e) => e.id).filter((id) => res[id] && !res[id].erro);
  const serie = new Map(ids.map((id) => [id, new Map(res[id].ts.map((t, j) => [t, res[id].rets[j]]))]));
  const M = {};
  for (const a of ids) {
    M[a] = {};
    for (const b of ids) {
      const xs = [], ys = [];
      for (const [t, v] of serie.get(a)) {
        const w = serie.get(b).get(t);
        if (w != null) { xs.push(v); ys.push(w); }
      }
      if (xs.length < 30) { M[a][b] = null; continue; }
      const mx = xs.reduce((s, v) => s + v, 0) / xs.length;
      const my = ys.reduce((s, v) => s + v, 0) / ys.length;
      let sxy = 0, sxx = 0, syy = 0;
      for (let j = 0; j < xs.length; j++) {
        sxy += (xs[j] - mx) * (ys[j] - my);
        sxx += (xs[j] - mx) ** 2; syy += (ys[j] - my) ** 2;
      }
      M[a][b] = sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
    }
  }
  return M;
}

/* Placar dia a dia: refaz as carteiras dos últimos N pregões e confronta com
   o que de fato aconteceu na abertura seguinte. É o acompanhamento que
   permite ver a estratégia rodando mesmo em dia que você não operou.

   v20 — antes isso só sabia refazer o MIX. Agora recebe a lista de carteiras
   escolhidas na aba OPERAR e devolve o placar de cada uma, tudo num passeio
   só pelas datas: refazer o dia é a parte cara, e ela é a mesma para todas. */
/* ============================================================
   v29 — EXPORTAÇÃO DAS OPERAÇÃO POR OPERAÇÃO (EXCEL)

   O app mostrava resultado agregado: curva, total, contribuição por
   papel. Faltava a linha crua — que noite, que papel, em que posição
   da lista ele entrou, com que preço e com que volume. Sem isso não
   dá para conferir a conta fora do app nem estudar o que os papéis
   escolhidos tinham em comum.

   Estas funções refazem exatamente o passeio do backtest (mesmo
   `elegiveisDoDia`, mesmo `escolhasDoDia`, mesmo `montarMix`), então
   as linhas exportadas são as MESMAS operações do gráfico — não uma
   reconstrução aproximada. Se um dia divergirem, é bug de uma das
   duas e o Excel serve de prova.
   ============================================================ */
export function operacoesDasEstrategias(pack, opts) {
  const { minVolMM, precoMin, topN, tsIni, tsFim } = opts;
  const termometro = opts.termometro || { ...TERMOMETRO_PADRAO, ...(opts.mixMax ? { normal: opts.mixMax } : {}) };
  opts = { ...opts, termometro };
  const minVol = minVolMM * 1e6;
  const N = pack.N;
  const achou = pack.dates.findIndex((t) => t >= (tsIni ?? -Infinity));
  const iIni = Math.max(120, achou < 0 ? N : achou);
  let iFim = N - 2;
  if (tsFim != null) for (let i = N - 2; i >= 0; i--) if (pack.dates[i] <= tsFim) { iFim = i; break; }

  const saida = new Map();
  const bloco = (id, nome) => {
    if (!saida.has(id)) saida.set(id, { id, nome, linhas: [] });
    return saida.get(id);
  };
  const linha = (k, i, top, extra) => {
    const ind = pack.ativos[k].ind;
    const aberturaVenda = ind.A[i + 1];
    const fech = ind.C[i];
    const over = ind.over[i + 1];
    return {
      compraTs: pack.dates[i], vendaTs: pack.dates[i + 1],
      ativo: pack.ativos[k].ativo, top,
      abertura: ind.A[i], maxima: ind.Hi[i], minima: ind.Lo[i], fech,
      volFin: ind.V[i], liq20: ind.liq20[i],
      aberturaVenda: Number.isFinite(aberturaVenda) ? aberturaVenda : null,
      resultado: Number.isFinite(over) ? over : null,
      gapBruto: Number.isFinite(aberturaVenda) && fech > 0 ? aberturaVenda / fech - 1 : null,
      varDia: ind.varDia[i], ibs: ind.ibs[i], rsi14: ind.rsi14[i],
      pos20: ind.pos20[i], pos60: ind.pos60[i],
      gapDoDia: ind.ovLast[i], ovWin60: ind.ovWin60[i],
      ...extra,
    };
  };
  /* Retorno da noite = peso igual entre os papéis com abertura na base.
     É a mesma conta do backtest; vai em toda linha da noite para dar
     para somar por data sem refazer média nenhuma. */
  const fecharNoite = (b, linhas) => {
    const com = linhas.filter((l) => l.resultado != null);
    /* Noite sem nenhuma abertura na base não é operação: o backtest não a
       conta, e a planilha não pode contar também — senão o número de
       noites do arquivo não fecha com o do gráfico. */
    if (com.length === 0) return;
    const ret = com.reduce((a, l) => a + l.resultado, 0) / com.length;
    for (const l of linhas) { l.nNoite = com.length; l.retNoite = ret; b.linhas.push(l); }
  };

  const cadNR = estenderCadeiaNR(pack, opts, iIni - 1, "principal");
  const cfgNR = cfgCadeia(opts, "principal");
  const cadFixo = estenderCadeiaNR(pack, opts, iIni - 1, "fixo");
  const cfgFixo = cfgCadeia(opts, "fixo");
  for (let i = iIni; i <= iFim; i++) {
    const eleg = elegiveisDoDia(pack, i, minVol, precoMin);
    if (eleg.length < MIN_ELEGIVEIS) {
      passoNR(pack, i, null, cadNR, cfgNR);
      passoNR(pack, i, null, cadFixo, cfgFixo);
      continue;
    }
    const pct = percentisDoDia(pack, i, eleg);
    const votos = new Map();
    for (const est of ESTRATEGIAS) {
      const esc = escolhasDoDia(pack, i, est, pct, eleg, topN);
      for (const c of esc) {
        const e = votos.get(c.k) ?? { n: 0, familias: new Set(), ativo: c.ativo, melhorPlacar: 0 };
        e.n++; e.familias.add(est.familia);
        if (c.placar > e.melhorPlacar) e.melhorPlacar = c.placar;
        votos.set(c.k, e);
      }
      if (esc.length === 0) continue;
      fecharNoite(bloco(est.id, est.nome),
        esc.map((c, j) => linha(c.k, i, j + 1, { placar: c.placar })));
    }
    const papeis = papeisDoDia(pack, i, termometro);
    if (votos.size > 0) {
      const cart = montarMix(votos, i, pack, { mixMax: papeis });
      if (cart.length)
        fecharNoite(bloco("mix", "MIX · peso igual"),
          cart.map((c, j) => linha(c.k, i, j + 1, { placar: c.melhorPlacar, votos: c.n, cruzado: c.cruzado ? "sim" : "não", papeisNoite: papeis })));
    }
    {
      const { carteira: cartNR, pulados } = passoNR(pack, i, votos, cadNR, cfgNR);
      const txtPulados = pulados.map((c) => c.ativo).join(", ");
      if (cartNR.length)
        fecharNoite(bloco("mix_nr", "MIX sem repetir"),
          cartNR.map((c, j) => linha(c.k, i, j + 1, {
            placar: c.melhorPlacar, votos: c.n, cruzado: c.cruzado ? "sim" : "não", pulados: txtPulados, papeisNoite: papeis,
          })));
    }
    {
      const { carteira: cartFixo, pulados, mixMax: nFixo } = passoNR(pack, i, votos, cadFixo, cfgFixo);
      const txtPulados = pulados.map((c) => c.ativo).join(", ");
      if (cartFixo.length)
        fecharNoite(bloco("mix_nr_fixo", "MIX sem repetir sem termometro"),
          cartFixo.map((c, j) => linha(c.k, i, j + 1, {
            placar: c.melhorPlacar, votos: c.n, cruzado: c.cruzado ? "sim" : "não", pulados: txtPulados, papeisNoite: nFixo,
          })));
    }
    const cruz = Array.from(votos.entries())
      .filter(([, e]) => e.familias.has("REV") && e.familias.has("PER"))
      .sort((a, b) => b[1].n - a[1].n)
      .slice(0, topN);
    if (cruz.length)
      fecharNoite(bloco("consenso", "Consenso Cruzado"),
        cruz.map(([k, e], j) => linha(k, i, j + 1, { placar: e.melhorPlacar, votos: e.n, cruzado: "sim" })));
  }
  return Array.from(saida.values());
}

/* As três do motor de janela não passam pelo pack: o backtest delas já
   devolve o diário com os papéis da noite em ordem de escolha, então as
   linhas saem daí, com OHLCV lido da base. Os indicadores do motor de
   placar ficam em branco — não entram na decisão dessas três. */
export function operacoesDaJanela(ds, res, nome, id) {
  if (!res || res.erro || !Array.isArray(res.diario)) return null;
  const linhas = [];
  for (const d of res.diario) {
    const iCompra = ds.posNoCalendario?.get(d.tsCompra);
    for (let j = 0; j < d.escolhidos.length; j++) {
      const tk = d.escolhidos[j];
      const arr = ds.byTicker.get(tk);
      if (!arr) continue;
      const rowC = arr.find((r) => r.ts === d.tsCompra);
      const rowV = arr.find((r) => r.ts === d.ts);
      if (!rowC) continue;
      linhas.push({
        compraTs: d.tsCompra, vendaTs: d.ts, ativo: tk, top: j + 1,
        abertura: rowC.abertura, maxima: rowC.maxima, minima: rowC.minima, fech: rowC.fech,
        volFin: rowC.vol, liq20: liquidezMedia(ds, tk, d.tsCompra),
        aberturaVenda: rowV?.abertura ?? null,
        resultado: rowV?.over ?? null,
        gapBruto: rowV?.abertura > 0 && rowC.fech > 0 ? rowV.abertura / rowC.fech - 1 : null,
        varDia: rowC.varDia ?? null, ibs: rowC.posRange ?? null,
        gapDoDia: rowC.over ?? null,
        nNoite: d.n, retNoite: d.ret,
        iCompra,
      });
    }
  }
  return linhas.length ? { id, nome, linhas } : null;
}

const COLS_OPER = [
  ["DATA COMPRA", (l) => fmtDate(l.compraTs), "txt"],
  ["DATA VENDA", (l) => (l.vendaTs != null ? fmtDate(l.vendaTs) : ""), "txt"],
  ["ATIVO", (l) => l.ativo, "txt"],
  ["TOP", (l) => l.top, "int"],
  ["ABERTURA", (l) => l.abertura, "num"],
  ["MÁXIMA", (l) => l.maxima, "num"],
  ["MÍNIMA", (l) => l.minima, "num"],
  ["FECHAMENTO (compra)", (l) => l.fech, "num"],
  ["VOLUME FIN. DO DIA", (l) => l.volFin, "din"],
  ["LIQ. 20 PREGÕES (podada)", (l) => l.liq20, "din"],
  ["ABERTURA DA VENDA", (l) => l.aberturaVenda, "num"],
  ["RESULTADO (líquido)", (l) => l.resultado, "pct"],
  ["GAP BRUTO", (l) => l.gapBruto, "pct"],
  ["VAR. DO DIA", (l) => l.varDia, "pct"],
  ["GAP DA NOITE ANTERIOR", (l) => l.gapDoDia, "pct"],
  ["IBS", (l) => l.ibs, "num4"],
  ["RSI 14", (l) => l.rsi14, "num"],
  ["POS. FAIXA 20", (l) => l.pos20, "num4"],
  ["POS. FAIXA 60", (l) => l.pos60, "num4"],
  ["ACERTO OVER 60", (l) => l.ovWin60, "pct"],
  ["PLACAR", (l) => l.placar, "num4"],
  ["VOTOS", (l) => l.votos, "int"],
  ["CRUZADO", (l) => l.cruzado, "txt"],
  ["PAPÉIS DA NOITE (termômetro)", (l) => l.papeisNoite, "int"],
  ["PAPÉIS NA NOITE", (l) => l.nNoite, "int"],
  ["RESULTADO DA NOITE", (l) => l.retNoite, "pct"],
  ["FORA POR REPETIR (MIX sem repetir)", (l) => l.pulados, "txt"],
];

const FMT_OPER = { pct: "0.00%", num: "0.00", num4: "0.0000", din: "#,##0", int: "0", txt: null };
const CASAS_OPER = { pct: 6, num: 2, num4: 4, din: 0, int: 0 };

function limparNomeAba(nome) {
  return String(nome).replace(/[\[\]\*\?\/\\:]/g, " ").slice(0, 28).trim() || "ABA";
}

/* Monta o arquivo: uma aba por estratégia + RESUMO. Os percentuais vão
   como fração com formato de %, para o Excel entender que 0,0043 é
   0,43% e não 0,0043%. */
export function montarPlanilhaOperacoes(blocos, meta) {
  const wb = XLSX.utils.book_new();
  const resumo = [
    ["Leilão Overnight — operações por estratégia"],
    ["período", meta.periodo],
    ["piso de liquidez", `R$ ${meta.minVolMM} MM (média de 20 pregões, 10% de maior volume descartados)`],
    ["preço mínimo", `R$ ${meta.precoMin}`],
    ["Top N", meta.topN],
    ["papéis no MIX", meta.mixMax],   /* v35 — texto do termômetro, ex.: "5 em dia de queda (>50%), 3 nos demais" */
    ["taxa por operação", `${meta.feePct}%`],
    ["janela do motor de janela", `${meta.lbDays} pregões`],
    ["gerado em", meta.geradoEm],
    [],
    ["ESTRATÉGIA", "NOITES", "OPERAÇÕES", "RESULTADO (soma)", "MÉDIA/NOITE", "ACERTO", "PIOR NOITE", "MELHOR NOITE"],
  ];
  for (const b of blocos) {
    const noites = new Map();
    for (const l of b.linhas) if (l.retNoite != null) noites.set(l.compraTs, l.retNoite);
    const rets = Array.from(noites.values());
    const soma = rets.reduce((a, v) => a + v, 0);
    resumo.push([
      b.nome, rets.length, b.linhas.length, soma,
      rets.length ? soma / rets.length : null,
      rets.length ? rets.filter((v) => v > 0).length / rets.length : null,
      rets.length ? Math.min(...rets) : null,
      rets.length ? Math.max(...rets) : null,
    ]);
  }
  const wsR = XLSX.utils.aoa_to_sheet(resumo);
  wsR["!cols"] = [{ wch: 26 }, { wch: 10 }, { wch: 12 }, { wch: 17 }, { wch: 13 }, { wch: 10 }, { wch: 12 }, { wch: 13 }];
  for (let r = 11; r < resumo.length; r++)
    for (const c of [3, 4, 5, 6, 7]) {
      const ref = XLSX.utils.encode_cell({ r, c });
      if (wsR[ref] && typeof wsR[ref].v === "number") wsR[ref].z = "0.00%";
    }
  XLSX.utils.book_append_sheet(wb, wsR, "RESUMO");

  for (const b of blocos) {
    const aoa = [COLS_OPER.map((c) => c[0])];
    for (const l of b.linhas)
      aoa.push(COLS_OPER.map(([, get, tipo]) => {
        const v = get(l);
        if (v === undefined || v === null || (typeof v === "number" && !Number.isFinite(v))) return "";
        /* Arredonda na origem: sem isto cada célula carrega 17 dígitos de
           ponto flutuante e o arquivo da base inteira passa de 30 MB. */
        if (typeof v === "number") return +v.toFixed(CASAS_OPER[tipo] ?? 4);
        return v;
      }));
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!cols"] = COLS_OPER.map(([nome]) => ({ wch: Math.max(9, Math.min(26, nome.length + 2)) }));
    for (let c = 0; c < COLS_OPER.length; c++) {
      const z = FMT_OPER[COLS_OPER[c][2]];
      if (!z) continue;
      for (let r = 1; r < aoa.length; r++) {
        const ref = XLSX.utils.encode_cell({ r, c });
        if (ws[ref] && typeof ws[ref].v === "number") ws[ref].z = z;
      }
    }
    XLSX.utils.book_append_sheet(wb, ws, limparNomeAba(b.nome));
  }
  return wb;
}

export function historicoCarteiras(pack, opts, nDias = 30, ids = ["mix"]) {
  const fim = pack.N - 1;
  const ini = Math.max(120, fim - nDias + 1);
  const acum = new Map(ids.map((id) => [id, { linhas: [], eq: 1 }]));
  /* v32 — o placar é teórico: no MIX sem repetir, a exclusão de cada dia é
     a carteira que a própria estratégia teria montado na véspera (a mesma
     cadeia do backtest), não o que você acompanhou. */
  const cadNR = ids.includes("mix_nr") ? estenderCadeiaNR(pack, opts, fim - 1) : null;
  for (let i = ini; i <= fim; i++) {
    const r = recomendacoesDoDia(pack, pack.dates[i], cadNR
      ? { ...opts, excluirOntem: cadNR.escolhidos.get(i - 1) ?? [], origemExclusao: "teorica" }
      : opts);
    if (r.erro) continue;
    for (const id of ids) {
      const c = r.carteiras[id];
      if (!c || c.itens.length === 0) continue;
      const A = acum.get(id);
      const l = {
        compraTs: pack.dates[i],
        /* v24 — a intradiária desmonta no fechamento do MESMO pregão, não na
           abertura do seguinte. Sem isto o placar dia a dia mostrava a data
           errada só para ela. */
        vendaTs: c.intraday ? pack.dates[i] : r.vendaTs,
        ativos: c.itens.map((x) => x.ativo),
        nPapeis: c.itens.length,
        resultado: c.resultado,
        amplitude: r.mercado.amplitude,
      };
      if (c.resultado) { A.eq = eqPasso(OPERA, A.eq, c.resultado.ret); l.eq = A.eq; }
      A.linhas.push(l);
    }
  }
  const saida = {};
  for (const [id, A] of acum) {
    const rets = A.linhas.filter((l) => l.resultado).map((l) => l.resultado.ret);
    saida[id] = {
      linhas: A.linhas.slice().reverse(),
      resumo: rets.length ? {
        n: rets.length,
        media: rets.reduce((a, b) => a + b, 0) / rets.length,
        acerto: rets.filter((v) => v > 0).length / rets.length,
        acumulado: A.eq - 1,
      } : null,
    };
  }
  return saida;
}

/* Compatibilidade: o placar só do MIX, no formato antigo. */
export function historicoMix(pack, opts, nDias = 30) {
  return historicoCarteiras(pack, opts, nDias, ["mix"]).mix;
}

/* Recomendações para uma data específica (o que operar hoje à noite). */
export function recomendacoesDoDia(pack, refTs, opts) {
  const { minVolMM, precoMin, topN } = opts;
  /* v35 — o termômetro decide quantos papéis o MIX leva hoje; `normal` é
     também o tamanho da lista do Consenso (era o antigo "papéis no MIX"). */
  const termometro = opts.termometro || { ...TERMOMETRO_PADRAO, ...(opts.mixMax ? { normal: opts.mixMax } : {}) };
  const mixMax = termometro.normal;
  const i = pack.dates.indexOf(refTs);
  if (i < 120) return { erro: "Data sem histórico suficiente (precisa de 120 pregões antes)." };
  const eleg = elegiveisDoDia(pack, i, minVolMM * 1e6, precoMin);
  if (eleg.length < MIN_ELEGIVEIS) {
    return { erro: `Só ${eleg.length} ativo(s) passam no piso de liquidez nesse dia — baixe o volume mínimo em CONFIGURAÇÕES.` };
  }
  const pct = percentisDoDia(pack, i, eleg);
  const papeisHoje = papeisDoDia(pack, i, termometro);

  const mercado = {
    amplitude: pack.amplitude[i],
    retMercado: pack.retMercado[i],
    nElegiveis: eleg.length,
    /* v35 — o que o termômetro decidiu para o MIX hoje */
    papeisMix: papeisHoje,
    termometro,
  };

  /* Data em que a posição é desmontada: abertura do pregão seguinte.
     Se esse pregão já está na base, a operação virou histórico e dá para
     mostrar o resultado de verdade em vez de promessa. */
  const vendaTs = i + 1 < pack.dates.length ? pack.dates[i + 1] : null;

  /* =================================================================
     v20 — UM FORMATO DE ITEM SÓ
     Antes o MIX produzia um objeto (preco, realizado, precoVenda, porques)
     e as listas por estratégia produziam outro (fech, sem resultado). Por
     isso a aba OPERAR só sabia montar a ordem do MIX: as outras não tinham
     os campos que o cartão de ordem usa. Agora todo item sai daqui, e
     qualquer estratégia pode virar carteira executável.
     ================================================================= */
  const item = (k, extra) => {
    const ind = pack.ativos[k].ind;
    /* v21 — TRÊS NÚMEROS SEPARADOS, não um só reconstruído.
         precoVenda  = abertura de D+1, o preço de verdade do leilão
         gapBruto    = abertura/fechamento - 1, sem taxa
         realizado   = o mesmo gap JÁ LÍQUIDO da taxa (é o `over` do dataset)
       O que vai para a conta de resultado, aqui e em qualquer outra aba,
       continua sendo `realizado`. O preço agora é só preço. */
    const liquido = vendaTs != null ? ind.over[i + 1] : NaN;
    const realizado = Number.isFinite(liquido) ? liquido : null;
    const preco = ind.C[i];
    const aberturaVenda = vendaTs != null ? ind.A[i + 1] : NaN;
    const precoVenda = realizado != null && Number.isFinite(aberturaVenda) && aberturaVenda > 0
      ? aberturaVenda : null;
    const gapBruto = precoVenda != null && Number.isFinite(preco) && preco > 0
      ? precoVenda / preco - 1 : null;
    return {
      k, ativo: pack.ativos[k].ativo,
      preco, fech: preco, volMed: ind.liq20[i],
      ibs: ind.ibs[i], varDia: ind.varDia[i], rsi14: ind.rsi14[i],
      pos60: ind.pos60[i], pctB: ind.pctB[i],
      ovWin120: ind.ovWin120[i], ovMean120: ind.ovMean120[i], ovLast: ind.ovLast[i],
      gapHoje: ind.ovLast[i],
      intraHoje: Number.isFinite(preco) && preco > 0
        && Number.isFinite(ind.varDia[i]) && Number.isFinite(ind.ovLast[i])
        ? (1 + ind.varDia[i]) / (1 + ind.ovLast[i]) - 1 : NaN,
      realizado, precoVenda, gapBruto,
      ...extra,
    };
  };

  /* Peso igual entre os papéis da lista — é como a carteira é montada na
     prática, e é a mesma conta que o backtest usa. */
  const resultadoDe = (itens) => {
    const com = itens.filter((c) => c.realizado != null);
    if (com.length === 0) return null;
    return {
      ret: com.reduce((s, c) => s + c.realizado, 0) / com.length,
      acertos: com.filter((c) => c.realizado > 0).length,
      total: com.length,
      parcial: com.length < itens.length,
    };
  };

  const votos = new Map();
  const listas = ESTRATEGIAS.map((est) => {
    const esc = escolhasDoDia(pack, i, est, pct, eleg, topN);
    for (const c of esc) {
      const e = votos.get(c.k) ?? { n: 0, familias: new Set(), ativo: c.ativo, melhorPlacar: 0 };
      e.n++; e.familias.add(est.familia);
      if (c.placar > e.melhorPlacar) e.melhorPlacar = c.placar;
      votos.set(c.k, e);
    }
    return {
      est,
      dormindo: est.regime && esc.length === 0,
      itens: esc.map((c) => item(c.k, { placar: c.placar })),
    };
  });
  const listas0 = listas;

  /* Quem apontou cada papel. Serve de "por que este papel está aqui" no
     cartão de ordem e, quando o operador segue mais de uma estratégia, para
     avisar que o mesmo papel está sendo comprado duas vezes. */
  const quemApontou = new Map();
  for (const L of listas)
    for (const it of L.itens) {
      const arr = quemApontou.get(it.ativo) ?? [];
      arr.push(L.est);
      quemApontou.set(it.ativo, arr);
    }
  for (const L of listas)
    for (const it of L.itens) it.porques = quemApontou.get(it.ativo) ?? [];

  const mix = montarMix(votos, i, pack, { mixMax: papeisHoje }).map((c) => item(c.k, {
    n: c.n, cruzado: c.cruzado, melhorPlacar: c.melhorPlacar,
    porques: quemApontou.get(c.ativo) ?? [],
  }));

  /* v32 — MIX sem repetir. Na aba OPERAR a exclusão vem de fora: são os
     papéis que você marcou em "acompanhar" no pregão anterior (sua entrada
     real). Sem essa lista (uso interno), vale a cadeia teórica do backtest. */
  let excluirOntem = opts.excluirOntem;
  let origemExclusao = opts.origemExclusao ?? "acompanhar";
  if (!Array.isArray(excluirOntem)) {
    excluirOntem = estenderCadeiaNR(pack, { minVolMM, precoMin, topN, termometro }, i - 1, "principal").escolhidos.get(i - 1) ?? [];
    origemExclusao = "teorica";
  }
  const puladosNR = [];
  const mixNR = montarMix(votos, i, pack, { mixMax: papeisHoje, excluir: new Set(excluirOntem), pulados: puladosNR })
    .map((c) => item(c.k, {
      n: c.n, cruzado: c.cruzado, melhorPlacar: c.melhorPlacar,
      porques: quemApontou.get(c.ativo) ?? [],
    }));

  /* Consenso: papel que aparece em várias estratégias ao mesmo tempo.
     É o sinal mais forte que o app consegue dar num dia. */
  const cont = new Map();
  for (const L of listas)
    for (const it of L.itens) {
      const e = cont.get(it.ativo) ?? { ativo: it.ativo, k: it.k, em: [], dados: it };
      e.em.push(L.est);
      cont.set(it.ativo, e);
    }
  for (const e of cont.values()) {
    const fams = new Set(e.em.map((x) => x.familia));
    e.cruzado = fams.has("REV") && fams.has("PER");
    e.familias = fams;
  }
  const todos = Array.from(cont.values()).filter((e) => e.em.length >= 2);
  const consenso = {
    /* confirmação cruzada: reversão E persistência apontam o mesmo papel.
       São motivos independentes — é o sinal mais forte do app. */
    cruzado: todos.filter((e) => e.cruzado).sort((a, b) => b.em.length - a.em.length),
    /* intensidade: várias estratégias da MESMA família. Não é confirmação
       independente, é o mesmo motivo em grau mais extremo. */
    intenso: todos.filter((e) => !e.cruzado).sort((a, b) => b.em.length - a.em.length),
  };

  const itensConsenso = consenso.cruzado.slice(0, mixMax)
    .map((e) => item(e.k, { cruzado: true, n: e.em.length, porques: e.em }));

  const resultado = resultadoDe(mix);

  /* =================================================================
     v20 — CATÁLOGO DE CARTEIRAS SEGUÍVEIS
     A aba OPERAR lê daqui. Cada entrada é uma lista pronta para virar
     ordem, com nome, cor, ficha do manual e o resultado da noite quando a
     abertura seguinte já está na base.
     ================================================================= */
  const carteiras = {
    mix: {
      id: "mix", nome: "MIX (portfólio)", cor: "#06D6A0", guia: "n_mix", combinada: true,
      resumo: "Junta o que todas as estratégias apontaram, põe na frente quem foi apontado pelas duas famílias e depois quem tem mais votos; o termômetro decide quantos papéis.",
      itens: mix, dormindo: false, resultado, papeisHoje,
    },
    mix_nr: {
      id: "mix_nr", nome: "MIX sem repetir", cor: COR_MIX_NR, guia: "n_mix_nr", combinada: true,
      resumo: "O MIX sem o papel da noite anterior: se um papel repetiu, entra o próximo da lista.",
      itens: mixNR, dormindo: false, resultado: resultadoDe(mixNR), papeisHoje,
      semRepetir: {
        origem: origemExclusao,
        ontemTs: i > 0 ? pack.dates[i - 1] : null,
        ontem: Array.from(new Set(excluirOntem)).sort(),
        pulados: puladosNR.map((c) => ({ ativo: c.ativo, pos: c.pos })),
      },
    },
    consenso: {
      id: "consenso", nome: "Consenso Cruzado", cor: "#FFD166", guia: "n_consenso", combinada: true,
      resumo: "Só o papel confirmado ao mesmo tempo pelas duas famílias de sinal.",
      itens: itensConsenso, dormindo: false, resultado: resultadoDe(itensConsenso),
    },
  };

  /* v24 — a carteira intradiária entra no mesmo catálogo, para aparecer no
     filtro da aba EXECUTAR junto com as outras. Ela tem forma própria (entra
     na abertura, sai no fechamento do MESMO dia), então o bloco de ordens é
     renderizado por um cartão diferente — a marca `intraday` faz esse desvio. */
  const intra = recomendacoesIntradia(pack, i, { minVolMM, precoMin, topN: INTRA_TOPN });
  carteiras.intraday = {
    ...CARTEIRA_INTRA, guia: "n_intraday", combinada: false, intraday: true,
    resumo: CARTEIRA_INTRA.resumo,
    itens: intra.erro ? [] : intra.itens,
    dormindo: !!intra.erro, erro: intra.erro || null,
    jaAndouMedio: intra.jaAndouMedio ?? null,
    margemRestante: intra.margemRestante ?? null,
    gapMediano: intra.gapMediano ?? null,
    resultado: intra.resultado || null,
  };
  for (const L of listas)
    carteiras[L.est.id] = {
      id: L.est.id, nome: L.est.nome, cor: L.est.cor, guia: "n_" + L.est.id, combinada: false,
      resumo: L.est.resumo, itens: L.itens, dormindo: L.dormindo,
      resultado: resultadoDe(L.itens),
    };

  return { mercado, listas, listas0, consenso, mix, carteiras, i, vendaTs, resultado };
}

/* ---------- ranking e sinais (iguais à v2) ---------- */
const BENCH_NAMES = ["IBOV", "BOVA11", "IBOVESPA", "BVSP", "^BVSP", "WIN$N", "INDFUT"];
function findBench(byTicker) {
  for (const n of BENCH_NAMES) if (byTicker.has(n)) return n;
  return null;
}
/* bench = { mode:'rv', ticker } ou { mode:'rf', annual (% a.a.) } */
function benchVarInWindow(ds, bench, winSet, nDias) {
  if (!bench) return null;
  if (bench.mode === "rf") return Math.pow(1 + bench.annual / 100, nDias / 252) - 1;
  if (bench.ticker && ds.byTicker.has(bench.ticker)) {
    const bw = ds.byTicker.get(bench.ticker).filter((r) => winSet.has(r.ts));
    if (bw.length >= 2) return bw[bw.length - 1].fech / bw[0].fech - 1;
  }
  return null;
}

export function computeRanking(ds, refTs, lbDays, minVolMM, topN, criterio, bench) {
  const { byTicker, dates } = ds;
  const refIdx = dates.indexOf(refTs);
  if (refIdx < 0) return { rows: [], windowDates: [] };
  const start = Math.max(0, refIdx - lbDays + 1);
  const windowDates = dates.slice(start, refIdx + 1);
  const winSet = new Set(windowDates);
  const minVol = minVolMM * 1e6;
  const out = [];
  const benchTicker = bench?.mode === "rv" ? bench.ticker : null;
  const ibovVar = benchVarInWindow(ds, bench, winSet, windowDates.length);
  for (const [ativo, arr] of byTicker) {
    if (ativo === benchTicker || FORA_DO_UNIVERSO.has(ativo)) continue;
    const inWin = arr.filter((r) => winSet.has(r.ts));
    const overs = inWin.filter((r) => r.over != null).map((r) => r.over);
    const nMin = Math.max(5, Math.floor(0.7 * windowDates.length));
    if (inWin.length < nMin || overs.length < 5) continue;
    /* v26 — o piso de liquidez é medido em 20 pregões, não na janela de
       análise. Antes, com janela de 12 meses, papel que secou nos últimos
       meses continuava passando — e era exatamente o papel que a média
       anual ainda fazia parecer líquido. O VOL MÉD da tabela e o teto de
       compra passam a ser esse mesmo número. */
    const volMed = liquidezMedia(ds, ativo, refTs);
    if (!(volMed >= minVol)) continue;
    const mean = overs.reduce((s, v) => s + v, 0) / overs.length;
    const win = overs.filter((v) => v > 0).length / overs.length;
    // Melhor pregão isolado da janela. Serve para desmascarar ativo cujo
    // resultado bom veio de um único dia e não de consistência.
    const maxDia = Math.max(...overs);
    const aparada = mediaAparada(overs);
    /* v22 — base fixa. Compor aqui penalizava papel volátil por um efeito
       (volatility drag) que não existe em quem opera sempre o mesmo valor:
       o ranking vinha enviesado contra justamente os papéis mais móveis. */
    let eq = 1, peak = 1, maxDD = 0;
    const curve = overs.map((v) => {
      eq = eqPasso(OPERA, eq, v);
      if (eq > peak) peak = eq;
      const dd = ddPasso(OPERA, eq, peak);
      if (dd < maxDD) maxDD = dd;
      return eq;
    });
    const comp = eq - 1; // resultado acumulado da estratégia na janela
    const stockVar = inWin[inWin.length - 1].fech / inWin[0].fech - 1; // variação da ação no período
    const atRef = inWin[inWin.length - 1];
    out.push({
      ativo, n: overs.length, volMed, mean, win, curve, maxDia, aparada,
      comp, maxDD, stockVar,
      lastClose: atRef.fech, lastTs: atRef.ts,
    });
  }
  const keyFn = criterio === "win" ? (r) => r.win
    : criterio === "aparada" ? (r) => (r.aparada ?? -1e9)
    : (r) => r.mean;
  out.sort((a, b) => keyFn(b) - keyFn(a));
  return { rows: out, windowDates, ibovVar };
}

function computeSignals(ds, refTs, minVolMM, benchTicker) {
  const out = [];
  const minVol = minVolMM * 1e6;
  for (const [ativo, arr] of ds.byTicker) {
    if (ativo === benchTicker || FORA_DO_UNIVERSO.has(ativo)) continue;
    const idx = arr.findIndex((r) => r.ts === refTs);
    if (idx < 1) continue;
    const row = arr[idx];
    const w = arr.slice(Math.max(0, idx - 19), idx + 1);
    const volMed = w.reduce((s, r) => s + r.vol, 0) / w.length;
    if (volMed < minVol) continue;
    if (row.varDia != null && row.varDia <= -0.02 && row.posRange <= 0.15) {
      out.push({ ativo, varDia: row.varDia, posRange: row.posRange, volMed, fech: row.fech });
    }
  }
  out.sort((a, b) => a.varDia - b.varDia);
  return out;
}

/* ---------- exportação consolidada ---------- */
function buildConsolidatedCSV(store) {
  const tickers = Array.from(store.keys()).sort(); // A -> Z
  const hasQtd = tickers.some((t) => {
    for (const r of store.get(t).values()) if (r.qtd != null) return true;
    return false;
  });
  const lines = [];
  for (const t of tickers) {
    const rows = Array.from(store.get(t).entries()).sort((a, b) => b[0] - a[0]); // mais novo em cima
    for (const [ts, r] of rows) {
      const base = [
        t, fmtDate(ts), numBR(r.abertura), numBR(r.maxima), numBR(r.minima),
        numBR(r.fech), numBR(r.vol, 2),
      ];
      if (hasQtd) base.push(r.qtd != null ? String(Math.round(r.qtd)) : "");
      lines.push(base.join(";"));
    }
  }
  return lines.join("\r\n");
}
function downloadCSV(text, filename) {
  const blob = new Blob(["\uFEFF" + text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/* ---------- carteira ponderada, benchmarks customizados e mês a mês ---------- */
const MESES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const ymOf = (ts) => { const d = new Date(ts); return d.getUTCFullYear() * 100 + (d.getUTCMonth() + 1); };

/* Eixo de tempo de um gráfico com várias séries.
   Fica fora do JSX de propósito: era exatamente aqui que estava o defeito
   (eixo = união pura das séries, sem amarra no período pedido) e regra
   enterrada dentro da renderização não dá para testar. */
export function eixoDoGrafico(series, runIni = -Infinity, runFim = Infinity) {
  return Array.from(new Set((series || []).flatMap((e) => (e?.curva || []).map((c) => c.ts))))
    .filter((ts) => ts >= runIni && ts <= runFim)
    .sort((a, b) => a - b);
}
function bestOf(o) {
  const cand = Object.entries(o).filter(([, v]) => v != null);
  if (cand.length === 0) return null;
  cand.sort((a, b) => b[1] - a[1]);
  return cand[0][0];
}

/* Série diária da carteira: over e pos ponderados pelos valores investidos.
 *
 * v18 — o encadeamento de ticker passa a valer AQUI também. Antes ele só era
 * aplicado na cesta padrão de referência; a carteira analisada lia byTicker
 * direto. Consequência prática: EMBJ3 só existe desde 03/11/2025 e BRAV3
 * desde 09/09/2024, então uma "cesta de 6 papéis" testada a partir de 2023
 * era, na maior parte do período, uma cesta de 4 — com PRIO3 e MGLU3
 * carregando 82% do peso sem que nada na tela dissesse isso.
 *
 * Os pesos continuam sendo renormalizados entre os papéis com dado no dia.
 * É isso que faz a noite descartada por evento societário simplesmente
 * sumir da conta daquele ativo, sem derrubar o dia inteiro. */
/* v25 — o período chega em dias (ts), não mais em aaaamm. No MÊS A MÊS a
   noite continua contando no dia da VENDA: é o dia em que o POS e o índice
   também se mexem, e é isso que põe as quatro colunas na mesma régua de
   calendário. */
function buildCarteiraSeries(ds, carteira, tsIni, tsFim, encadear, feePct) {
  const membros = carteira.filter((c) => c.valor > 0 &&
    (ds.byTicker.has(c.ativo) || (encadear && ENCADEAMENTO[c.ativo])));
  if (membros.length === 0) return [];
  const idx = membros.map((m) => ({ ...m, s: serieEncadeada(ds, m.ativo, encadear, feePct) }));
  const out = [];
  for (const ts of ds.dates) {
    if (ts < tsIni || ts > tsFim) continue;
    let wOver = 0, sOver = 0, wPos = 0, sPos = 0;
    for (const m of idx) {
      const o = m.s.over.get(ts);
      const v = m.s.varDia.get(ts);
      if (o != null) { sOver += m.valor * o; wOver += m.valor; }
      if (v != null) { sPos += m.valor * v; wPos += m.valor; }
    }
    if (wOver > 0 || wPos > 0) {
      out.push({ ts, over: wOver > 0 ? sOver / wOver : null, pos: wPos > 0 ? sPos / wPos : null });
    }
  }
  return out;
}

/* retornos diários de um benchmark segundo a especificação:
   {type:'custom', points} | {type:'rf', annual} | {type:'ticker', t, modo}
 *
 * v21 — BENCHMARK DE TICKER TEM DOIS MODOS, E SÓ UM DELES OPERA.
 *
 *   modo 'pos'  (padrão) — comprar e ficar. É uma posição, não uma operação
 *                          por noite: usa varDia (fech/fech) e NÃO leva taxa.
 *                          Vale para IBOV, BOVA11 comprado e esquecido, etc.
 *
 *   modo 'over' — comprar no fechamento e vender na abertura, TODA NOITE.
 *                 Isso é operar 240 vezes por ano, então a taxa TEM que
 *                 entrar, senão o benchmark ganha uma vantagem que não
 *                 existe na corretora. Usa `over`, que já sai líquido de
 *                 `calcularOvernight` — mesma conta da carteira OVER, na
 *                 mesma régua.
 *
 * Regra geral do app: comparação de POSIÇÃO não tem taxa; comparação de
 * OPERAÇÃO tem, sempre, e pelo mesmo caminho de todo o resto. */
export function benchDaily(ds, spec, ts) {
  if (!spec) return null;
  if (spec.type === "custom") return spec.map.get(ts) ?? null;
  if (spec.type === "ticker" && ds.byTicker.has(spec.t)) {
    const r = spec.map.get(ts);
    if (!r) return null;
    return spec.modo === "over" ? (r.over ?? null) : (r.varDia ?? null);
  }
  return null; // rf tratado por mês
}

/* Rótulo curto do benchmark de ticker. O export em PNG corta em 9 caracteres,
   por isso o sufixo é " ON" e não " overnight". */
export function labelBenchTicker(spec) {
  if (!spec || spec.type !== "ticker" || !spec.t) return "BENCH";
  return spec.modo === "over" ? `${spec.t} ON` : spec.t;
}
function specWithMap(ds, spec) {
  if (!spec) return null;
  if (spec.type === "custom") return { ...spec, map: new Map(spec.points) };
  if (spec.type === "ticker" && ds.byTicker.has(spec.t))
    return { ...spec, map: new Map(ds.byTicker.get(spec.t).map((r) => [r.ts, r])) };
  return spec;
}

/* matriz mês a mês da carteira: OVER, POS, BENCH e IBOV */
/* Pregões que um mês de calendário tem por inteiro. Para mês já fechado na
   base, é a contagem real; para o mês corrente, dias úteis menos feriado
   da B3 — senão um mês pela metade valeria como mês cheio. */
function pregoesDoMes(ds, ym) {
  const y = Math.floor(ym / 100), m = ym % 100;
  let naBase = 0;
  for (const ts of ds.dates) if (ymOf(ts) === ym) naBase++;
  const ultimo = ds.dates.length ? ymOf(ds.dates[ds.dates.length - 1]) : null;
  if (ultimo != null && ym < ultimo) return naBase;
  let uteis = 0;
  const nDias = new Date(Date.UTC(y, m, 0)).getUTCDate();
  for (let d = 1; d <= nDias; d++) {
    const dt = new Date(Date.UTC(y, m - 1, d)), dow = dt.getUTCDay();
    if (dow !== 0 && dow !== 6 && !FERIADOS_B3.has(dt.toISOString().slice(0, 10))) uteis++;
  }
  return Math.max(uteis, naBase);
}

export function computeMesames(ds, carteira, benchSpec, ibovTicker, tsIni, tsFim, encadear, feePct) {
  const serie = buildCarteiraSeries(ds, carteira, tsIni, tsFim, encadear, feePct);
  if (serie.length === 0) return null;
  return gridMesames(ds, serie, benchSpec, ibovTicker);
}

/* ============================================================
   v29 — MÊS A MÊS DE QUALQUER ESTRATÉGIA

   A matriz mensal só sabia ler a carteira manual. O motor dela, no
   entanto, não depende de carteira nenhuma: precisa de uma lista de
   noites com retorno. Então o núcleo virou `gridMesames`, que recebe
   a série pronta, e existe um segundo portão de entrada para as
   curvas das estratégias — que já saem do backtest no formato
   { ts (data da VENDA), ret }.

   A coluna POS fica vazia nas estratégias de propósito: “manter
   posicionado nos mesmos ativos” não existe quando a lista de ativos
   muda toda noite. Inventar um número ali seria comparar com uma
   carteira que ninguém consegue montar.
   ============================================================ */
export function mesamesDeCurva(ds, curva, benchSpec, ibovTicker) {
  if (!Array.isArray(curva) || curva.length === 0) return null;
  const serie = curva
    .filter((r) => r && r.ts != null && Number.isFinite(r.ret))
    .map((r) => ({ ts: r.ts, over: r.ret, pos: null }));
  if (serie.length === 0) return null;
  return gridMesames(ds, serie, benchSpec, ibovTicker);
}

function gridMesames(ds, serie, benchSpec, ibovTicker) {
  const bs = specWithMap(ds, benchSpec);
  const ib = ibovTicker ? specWithMap(ds, { type: "ticker", t: ibovTicker }) : null;
  /* v22 — cada coluna acumula na sua própria régua. OVER opera com base
     fixa (soma); POS e IBOV são posição (composto); o BENCH segue o modo
     escolhido. Ver o bloco REGIME DE ACUMULAÇÃO. */
  const REG = { over: OPERA, pos: POSICAO, bench: regimeDoBench(bs), ibov: POSICAO };
  const acc = new Map(); // ym -> {over,pos,bench,ibov, nOver...}
  const zero = () => ({
    over: acumIdent(REG.over), pos: acumIdent(REG.pos),
    bench: acumIdent(REG.bench), ibov: acumIdent(REG.ibov),
    nOver: 0, nPos: 0, nBench: 0, nIbov: 0,
  });
  const push = (ym, key, v) => {
    if (v == null) return;
    if (!acc.has(ym)) acc.set(ym, zero());
    const o = acc.get(ym);
    o[key] = acumJunta(REG[key], o[key], v);
    o["n" + key[0].toUpperCase() + key.slice(1)]++;
  };
  for (const r of serie) { push(ymOf(r.ts), "over", r.over); push(ymOf(r.ts), "pos", r.pos); }
  for (const r of serie) {
    if (bs && bs.type !== "rf") push(ymOf(r.ts), "bench", benchDaily(ds, bs, r.ts));
    if (ib) push(ymOf(r.ts), "ibov", benchDaily(ds, ib, r.ts));
  }
  if (bs && bs.type === "rf") {
    /* Renda fixa é posição: o mês é a taxa equivalente mensal e os meses
       compõem entre si — 12% a.a. em 3 anos e 9 meses dá 53%, não 44,9%.
       v25 — com período por dia, mês pela metade leva a fração do mês que
       está no recorte (pregões dentro ÷ pregões do mês). Mês inteiro dá
       fração 1 e fica idêntico ao que era. */
    const mensal = Math.pow(1 + bs.annual / 100, 1 / 12) - 1;
    const dentro = new Map();
    for (const r of serie) { const ym = ymOf(r.ts); dentro.set(ym, (dentro.get(ym) ?? 0) + 1); }
    for (const ym of acc.keys()) {
      const o = acc.get(ym);
      const total = pregoesDoMes(ds, ym);
      const frac = total > 0 ? Math.min(1, (dentro.get(ym) ?? 0) / total) : 1;
      o.bench = Math.pow(1 + mensal, frac); o.nBench = 1;
    }
  }
  const years = Array.from(new Set(Array.from(acc.keys()).map((ym) => Math.floor(ym / 100)))).sort((a, b) => b - a);
  const cell = (ym, k) => {
    const o = acc.get(ym);
    if (!o) return null;
    const n = o["n" + k[0].toUpperCase() + k.slice(1)];
    return n > 0 ? acumFecha(REG[k], o[k]) : null;
  };
  const KEYS = ["over", "pos", "bench", "ibov"];
  const grid = years.map((y) => {
    const meses = MESES.map((_, i) => {
      const ym = y * 100 + i + 1;
      return { over: cell(ym, "over"), pos: cell(ym, "pos"), bench: cell(ym, "bench"), ibov: cell(ym, "ibov") };
    });
    const anual = {};
    for (const k of KEYS) {
      let acc2 = acumIdent(REG[k]), has = false;
      for (const m of meses) if (m[k] != null) { acc2 = acumJunta(REG[k], acc2, m[k]); has = true; }
      anual[k] = has ? acumFecha(REG[k], acc2) : null;
    }
    return { year: y, meses, anual, best: bestOf(anual) };
  });
  const total = {};
  for (const k of KEYS) {
    let acc2 = acumIdent(REG[k]), has = false;
    for (const g of grid) if (g.anual[k] != null) { acc2 = acumJunta(REG[k], acc2, g.anual[k]); has = true; }
    total[k] = has ? acumFecha(REG[k], acc2) : null;
  }
  return { grid, total, best: bestOf(total), serie, regimes: REG };
}

/* leitura de arquivo de benchmark (csv/xlsx, 2 colunas: data; resultado diário) */
function excelSerialToTs(n) { return Math.round((n - 25569) * 86400000); }
async function parseBenchmarkFile(file) {
  const isXls = /\.(xlsx|xls)$/i.test(file.name);
  let rows = [];
  if (isXls) {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: "array" });
    const ws = wb.Sheets[wb.SheetNames[0]];
    rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true });
  } else {
    const text = await new Promise((res, rej) => {
      const rd = new FileReader();
      rd.onload = () => res(rd.result); rd.onerror = () => rej(new Error("leitura"));
      rd.readAsText(file, "ISO-8859-1");
    });
    rows = Papa.parse(text, { delimiter: "", skipEmptyLines: true }).data;
  }
  const pts = []; let anyPct = false;
  for (const r of rows) {
    if (!r || r.length < 2) continue;
    let ts = null;
    const d0 = r[0];
    if (typeof d0 === "number" && d0 > 20000 && d0 < 80000) ts = excelSerialToTs(d0);
    else ts = parseDateBR(String(d0));
    if (ts == null) continue;
    let v = r[1];
    if (typeof v === "string") {
      if (v.includes("%")) anyPct = true;
      v = parseFloat(v.replace(/%/g, "").trim().replace(/\./g, "").replace(",", "."));
      if (isNaN(v)) v = parseFloat(String(r[1]).replace(/%/g, "").trim());
    }
    if (typeof v !== "number" || isNaN(v)) continue;
    pts.push([ts, v]);
  }
  if (pts.length === 0) return { points: [], asPercent: false };
  const absMed = pts.map((p) => Math.abs(p[1])).sort((a, b) => a - b)[Math.floor(pts.length / 2)];
  const asPercent = anyPct || absMed > 0.5; // valores tipo 0,45 => 0,45% ; tipo 0,0045 => já é fração
  const seen = new Map();
  for (const [ts, v] of pts) seen.set(ts, asPercent ? v / 100 : v);
  const points = Array.from(seen.entries()).sort((a, b) => a[0] - b[0]);
  return { points, asPercent };
}

/* desenha o painel mês a mês num canvas e baixa como PNG */
function exportMesamesPNG(comp, tituloCarteira, metricLabel, labelPeriodo, colLabels) {
  const rows = comp.grid;
  const colW = 60, rowH = 26, labW = 50, sumW = 76, bestW = 66;
  const w = labW + 12 * colW + 10 + sumW * 4 + bestW + 24;
  const h = 78 + (rows.length + 1) * rowH + 40;
  const cv = document.createElement("canvas");
  const scale = 2;
  cv.width = w * scale; cv.height = h * scale;
  const c = cv.getContext("2d");
  c.scale(scale, scale);
  const C = { bg: "#0E1116", panel: "#161B22", line: "#28313D", text: "#E8E4DA", dim: "#8B94A1", up: "#1F5C44", down: "#6B2B27", upT: "#7BE0B4", downT: "#F0A09A", amber: "#F0B347" };
  c.fillStyle = C.bg; c.fillRect(0, 0, w, h);
  c.fillStyle = C.amber; c.font = "700 14px monospace";
  c.fillText(`${tituloCarteira} — MÊS A MÊS`, 12, 24);
  c.fillStyle = C.dim; c.font = "11px monospace";
  c.fillText(`matriz: ${metricLabel} · período: ${labelPeriodo} · gerado em ${new Date().toLocaleDateString("pt-BR")}`, 12, 42);
  const x0 = 12, y0 = 56;
  c.font = "10px monospace"; c.fillStyle = C.dim;
  MESES.forEach((m, i) => c.fillText(m, x0 + labW + i * colW + 16, y0 + 14));
  const xSum = x0 + labW + 12 * colW + 10;
  colLabels.forEach((t, i) => c.fillText(String(t).slice(0, 9), xSum + i * sumW + 4, y0 + 14));
  c.fillText("MELHOR", xSum + 4 * sumW + 6, y0 + 14);
  const pct = (v, dec = 1) => (v * 100).toFixed(dec).replace(".", ",") + "%";
  const metricKey = comp.metricKey;
  rows.forEach((g, ri) => {
    const y = y0 + 20 + ri * rowH;
    c.fillStyle = C.text; c.font = "700 11px monospace";
    c.fillText(String(g.year), x0, y + 17);
    g.meses.forEach((m, mi) => {
      const v = m[metricKey];
      const x = x0 + labW + mi * colW;
      if (v == null) { c.fillStyle = C.panel; c.fillRect(x, y, colW - 3, rowH - 3); }
      else {
        c.fillStyle = v >= 0 ? C.up : C.down;
        c.fillRect(x, y, colW - 3, rowH - 3);
        c.fillStyle = v >= 0 ? C.upT : C.downT;
        c.font = "10px monospace";
        c.fillText(pct(v), x + 4, y + 16);
      }
    });
    ["over", "pos", "bench", "ibov"].forEach((k, i) => {
      const v = g.anual[k];
      const x = xSum + i * sumW;
      c.fillStyle = v == null ? C.panel : v >= 0 ? C.up : C.down;
      c.fillRect(x, y, sumW - 4, rowH - 3);
      if (v != null) {
        c.fillStyle = v >= 0 ? C.upT : C.downT;
        c.font = "700 10px monospace";
        c.fillText(pct(v), x + 4, y + 16);
      }
    });
    c.fillStyle = C.amber; c.font = "700 9px monospace";
    if (g.best) c.fillText(String(colLabels[["over","pos","bench","ibov"].indexOf(g.best)] ?? g.best).slice(0, 9), xSum + 4 * sumW + 6, y + 16);
  });
  const yT = y0 + 20 + rows.length * rowH + 8;
  c.strokeStyle = C.line; c.beginPath(); c.moveTo(x0, yT - 4); c.lineTo(w - 12, yT - 4); c.stroke();
  c.fillStyle = C.text; c.font = "700 11px monospace";
  c.fillText("TOTAL", x0, yT + 14);
  ["over", "pos", "bench", "ibov"].forEach((k, i) => {
    const v = comp.total[k];
    if (v != null) {
      c.fillStyle = v >= 0 ? C.upT : C.downT;
      c.fillText(pct(v, 1), xSum + i * sumW + 4, yT + 14);
    }
  });
  c.fillStyle = C.amber;
  if (comp.best) c.fillText("★", xSum + 4 * sumW + 6, yT + 14);
  cv.toBlob((blob) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `mes_a_mes.png`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, "image/png");
}

/* ---------- componentes visuais ---------- */
function Spark({ curve, w = 96, h = 26 }) {
  if (!curve || curve.length < 2) return null;
  const min = Math.min(...curve, 1), max = Math.max(...curve, 1);
  const span = max - min || 1;
  const pts = curve.map((v, i) => {
    const x = (i / (curve.length - 1)) * w;
    const y = h - ((v - min) / span) * (h - 3) - 1.5;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const upTrend = curve[curve.length - 1] >= 1;
  return (
    <svg width={w} height={h} style={{ display: "block" }} aria-hidden="true">
      <polyline points={pts.join(" ")} fill="none" stroke={upTrend ? T.up : T.down} strokeWidth="1.5" />
    </svg>
  );
}

function Chip({ active, children, onClick, disabled = false }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        padding: "6px 12px", borderRadius: 6, cursor: disabled ? "not-allowed" : "pointer",
        fontFamily: T.mono, fontSize: 12.5, letterSpacing: 0.3,
        border: `1px solid ${active ? T.amber : T.line}`,
        background: active ? T.amberSoft : "transparent",
        color: disabled ? T.faint : active ? T.amber : T.dim,
        opacity: disabled ? 0.6 : 1,
        transition: "all .15s",
      }}
    >
      {children}
    </button>
  );
}

function Field({ label, children }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
      <span style={{ fontSize: 10.5, letterSpacing: 1.4, textTransform: "uppercase", color: T.faint, fontFamily: T.mono }}>
        {label}
      </span>
      {children}
    </label>
  );
}

/* v27 — número da base com rótulo em cima, para achar sem ler a linha toda. */
function Stat({ label, children, color }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <span style={{
        fontFamily: T.mono, fontSize: 9.5, letterSpacing: 1.3,
        textTransform: "uppercase", color: T.faint,
      }}>{label}</span>
      <span style={{ fontFamily: T.mono, fontSize: 12.5, color: color || T.text }}>
        {children}
      </span>
    </div>
  );
}

const inputStyle = {
  background: T.panelSoft, border: `1px solid ${T.line}`, borderRadius: 6,
  color: T.text, padding: "7px 10px", fontFamily: T.mono, fontSize: 13, minWidth: 90,
};
const btnStyle = {
  ...inputStyle, cursor: "pointer", minWidth: 0,
};

/* v35 — campo numérico da aba CONFIGURAÇÕES. Guarda o texto enquanto você
   digita e só grava ao sair do campo (ou Enter): sem isso, a faixa mínima
   de um campo (ex.: limiar de 30%) cortaria o número no meio da digitação.
   Aceita vírgula ou ponto. */
function CampoCfg({ valor, onCommit, largura = 110, sufixo }) {
  const [txt, setTxt] = useState(String(valor).replace(".", ","));
  useEffect(() => { setTxt(String(valor).replace(".", ",")); }, [valor]);
  const gravar = () => {
    const v = parseFloat(String(txt).trim().replace(",", "."));
    if (Number.isFinite(v)) onCommit(v);
    else setTxt(String(valor).replace(".", ","));
  };
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
      <input type="text" inputMode="decimal" value={txt}
        onChange={(e) => setTxt(e.target.value)}
        onBlur={gravar}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
        style={{ ...inputStyle, width: largura, boxSizing: "border-box" }} />
      {sufixo && <span style={{ fontSize: 12, color: T.faint }}>{sufixo}</span>}
    </span>
  );
}

/* PROPOSTA: agrupa controles soltos em blocos com finalidade declarada. */
function Grupo({ titulo, children }) {
  return (
    <div style={{
      display: "flex", flexDirection: "column", gap: 9,
      padding: "0 20px 0 14px", borderLeft: `2px solid ${T.line}`,
    }}>
      <span style={{ fontSize: 9.5, letterSpacing: 1.8, textTransform: "uppercase", color: T.amber, fontFamily: T.mono }}>
        {titulo}
      </span>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 14, alignItems: "flex-end" }}>
        {children}
      </div>
    </div>
  );
}


/* =====================================================================
   CALENDÁRIO EM TRÊS NÍVEIS
   =====================================================================
   Abre nos DIAS do mês corrente. O cabeçalho é clicável e sobe um nível:
     dias  --clique no "agosto 2026"-->  meses do ano
     meses --clique no "2026"        -->  lista de anos
   Escolher desce de volta: ano -> meses -> dias -> valor escolhido.

   modo="dia" devolve o timestamp do dia; modo="mes" devolve o timestamp
   do primeiro dia do mês (quem chama converte para o formato que usa).

   `diasValidos` (Set de timestamps) marca os pregões existentes: dia sem
   pregão fica apagado e não clicável, e mês/ano sem nenhum pregão também.
   ===================================================================== */
const MESES_LONGOS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const MESES_CURTOS = ["jan", "fev", "mar", "abr", "mai", "jun",
  "jul", "ago", "set", "out", "nov", "dez"];
const DOW_MINI = ["D", "S", "T", "Q", "Q", "S", "S"];

function SeletorCalendario({ modo = "dia", valorTs, onEscolher, minTs, maxTs, diasValidos, textoBotao }) {
  const [aberto, setAberto] = useState(false);
  const [nivel, setNivel] = useState(modo === "mes" ? "mes" : "dia");
  const base = valorTs != null ? new Date(valorTs) : new Date();
  const [ano, setAno] = useState(base.getUTCFullYear());
  const [mes, setMes] = useState(base.getUTCMonth());

  // reposiciona o cursor sempre que reabrir
  const abrir = () => {
    const b = valorTs != null ? new Date(valorTs) : new Date();
    setAno(b.getUTCFullYear());
    setMes(b.getUTCMonth());
    setNivel(modo === "mes" ? "mes" : "dia");
    setAberto(true);
  };

  const anoMin = minTs != null ? new Date(minTs).getUTCFullYear() : ano - 5;
  const anoMax = maxTs != null ? new Date(maxTs).getUTCFullYear() : ano + 5;

  const dentroDoLimite = (ts) =>
    (minTs == null || ts >= minTs) && (maxTs == null || ts <= maxTs);

  const diaValido = (ts) => {
    if (!dentroDoLimite(ts)) return false;
    if (diasValidos) return diasValidos.has(ts);
    return true;
  };

  const mesTemDia = (a, m) => {
    const ultimo = new Date(Date.UTC(a, m + 1, 0)).getUTCDate();
    for (let d = 1; d <= ultimo; d++) {
      if (diaValido(Date.UTC(a, m, d))) return true;
    }
    return false;
  };
  const anoTemDia = (a) => {
    for (let m = 0; m < 12; m++) if (mesTemDia(a, m)) return true;
    return false;
  };

  const escolher = (ts) => { onEscolher(ts); setAberto(false); };

  const cel = {
    border: "none", background: "transparent", color: T.text,
    fontFamily: T.mono, fontSize: 13, borderRadius: 6, cursor: "pointer",
    padding: 0, lineHeight: 1,
  };
  const celDesativada = { ...cel, color: T.line, cursor: "default" };

  const rotulo = textoBotao ?? (
    valorTs == null ? "—"
      : modo === "mes"
        ? `${String(new Date(valorTs).getUTCMonth() + 1).padStart(2, "0")}/${new Date(valorTs).getUTCFullYear()}`
        : fmtDate(valorTs)
  );

  /* v25 — o calendário quase sempre mora dentro de um <Field>, que é um
     <label>. Clique em área que não é botão (o fundo que fecha, o espaço
     entre os dias) fazia o label repassar o clique para o botão do
     calendário, que reabria na hora: clicar fora não fechava. Cancelar a
     ação padrão aqui dentro corta esse repasse; os botões seguem normais. */
  return (
    <div style={{ position: "relative", display: "inline-block" }} onClick={(e) => e.preventDefault()}>
      <button onClick={abrir}
        style={{ ...inputStyle, cursor: "pointer", textAlign: "left", minWidth: modo === "mes" ? 108 : 128 }}>
        {rotulo}
      </button>

      {aberto && (
        <>
          <div onClick={() => setAberto(false)}
            style={{ position: "fixed", inset: 0, zIndex: 40 }} />
          <div style={{
            position: "absolute", top: "calc(100% + 6px)", left: 0, zIndex: 41,
            background: T.panelSoft, border: `1px solid ${T.line}`, borderRadius: 10,
            padding: 12, width: 268, boxShadow: "0 12px 32px rgba(0,0,0,.55)",
          }}>

            {/* cabeçalho: sobe um nível */}
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 10 }}>
              {nivel !== "ano" && (
                <button
                  onClick={() => {
                    if (nivel === "dia") { if (modo === "dia") setNivel("mes"); }
                    else setNivel("ano");
                  }}
                  style={{
                    ...btnStyle, flex: 1, padding: "8px 10px", fontSize: 13,
                    color: T.amber, borderColor: T.amber, textAlign: "center", fontWeight: 700,
                  }}>
                  {nivel === "dia" ? `${MESES_LONGOS[mes]} ${ano}` : `${ano}`}
                </button>
              )}
              {nivel === "ano" && (
                <div style={{
                  flex: 1, textAlign: "center", fontFamily: T.mono, fontSize: 12,
                  letterSpacing: 1.4, color: T.faint, padding: "9px 0",
                }}>ESCOLHA O ANO</div>
              )}
              {nivel === "dia" && (
                <>
                  <button onClick={() => { const d = new Date(Date.UTC(ano, mes - 1, 1)); setAno(d.getUTCFullYear()); setMes(d.getUTCMonth()); }}
                    style={{ ...btnStyle, minWidth: 34, padding: "8px 0", color: T.dim }}>‹</button>
                  <button onClick={() => { const d = new Date(Date.UTC(ano, mes + 1, 1)); setAno(d.getUTCFullYear()); setMes(d.getUTCMonth()); }}
                    style={{ ...btnStyle, minWidth: 34, padding: "8px 0", color: T.dim }}>›</button>
                </>
              )}
            </div>

            {/* nível DIAS */}
            {nivel === "dia" && (() => {
              const primeiro = new Date(Date.UTC(ano, mes, 1)).getUTCDay();
              const ultimo = new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate();
              const celulas = [];
              for (let i = 0; i < primeiro; i++) celulas.push(null);
              for (let d = 1; d <= ultimo; d++) celulas.push(d);
              return (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(7,1fr)", gap: 2, marginBottom: 4 }}>
                    {DOW_MINI.map((d, i) => (
                      <div key={i} style={{ textAlign: "center", fontSize: 10, color: T.faint, fontFamily: T.mono, padding: "2px 0" }}>{d}</div>
                    ))}
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(7,1fr)", gap: 2 }}>
                    {celulas.map((d, i) => {
                      if (d == null) return <div key={"v" + i} />;
                      const ts = Date.UTC(ano, mes, d);
                      const ok = diaValido(ts);
                      const sel = valorTs != null && ts === valorTs;
                      return (
                        <button key={d} disabled={!ok}
                          onClick={() => escolher(ts)}
                          style={{
                            ...(ok ? cel : celDesativada), height: 34,
                            background: sel ? T.amber : "transparent",
                            color: sel ? "#12100C" : (ok ? T.text : T.line),
                            fontWeight: sel ? 700 : 400,
                          }}>
                          {d}
                        </button>
                      );
                    })}
                  </div>
                </>
              );
            })()}

            {/* nível MESES */}
            {nivel === "mes" && (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 6 }}>
                {MESES_CURTOS.map((nome, m) => {
                  const ok = mesTemDia(ano, m);
                  const sel = valorTs != null &&
                    new Date(valorTs).getUTCFullYear() === ano &&
                    new Date(valorTs).getUTCMonth() === m;
                  return (
                    <button key={nome} disabled={!ok}
                      onClick={() => {
                        setMes(m);
                        if (modo === "mes") escolher(Date.UTC(ano, m, 1));
                        else setNivel("dia");
                      }}
                      style={{
                        ...(ok ? cel : celDesativada), height: 42,
                        background: sel ? T.amber : "transparent",
                        color: sel ? "#12100C" : (ok ? T.text : T.line),
                        fontWeight: sel ? 700 : 400,
                      }}>
                      {nome}
                    </button>
                  );
                })}
              </div>
            )}

            {/* nível ANOS */}
            {nivel === "ano" && (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 6, maxHeight: 220, overflowY: "auto" }}>
                {Array.from({ length: anoMax - anoMin + 1 }, (_, i) => anoMin + i).map((a) => {
                  const ok = anoTemDia(a);
                  const sel = a === ano;
                  return (
                    <button key={a} disabled={!ok}
                      onClick={() => { setAno(a); setNivel("mes"); }}
                      style={{
                        ...(ok ? cel : celDesativada), height: 42,
                        background: sel ? T.amber : "transparent",
                        color: sel ? "#12100C" : (ok ? T.text : T.line),
                        fontWeight: sel ? 700 : 400,
                      }}>
                      {a}
                    </button>
                  );
                })}
              </div>
            )}

          </div>
        </>
      )}
    </div>
  );
}

/* v25 — PERÍODO POR DIA EM TODO O APP
   O calendário já descia até o dia; quem travava no mês era o antigo
   SeletorMes, usado nos quatro lugares com período (SINAIS DO DIA,
   COMPARAR, RESULTADOS e MÊS A MÊS). Agora todos usam este par. Só pregão
   existente é clicável: fim de semana e feriado ficam apagados, e o
   cabeçalho do calendário continua subindo para mês e ano para navegar
   rápido. Escolher um De depois do Até (ou o contrário) arrasta a outra
   ponta junto, para o período nunca ficar invertido. */
function SeletorDia({ value, onChange, dates }) {
  const validos = useMemo(() => new Set(dates || []), [dates]);
  if (!dates || dates.length === 0) return null;
  return (
    <SeletorCalendario
      modo="dia"
      valorTs={value}
      minTs={dates[0]}
      maxTs={dates[dates.length - 1]}
      diasValidos={validos}
      onEscolher={onChange}
    />
  );
}

function CamposPeriodo({ de, ate, onDe, onAte, dates }) {
  return (
    <>
      <Field label="De">
        <SeletorDia value={de} dates={dates}
          onChange={(ts) => { onDe(ts); if (ate != null && ts > ate) onAte(ts); }} />
      </Field>
      <Field label="Até">
        <SeletorDia value={ate} dates={dates}
          onChange={(ts) => { onAte(ts); if (de != null && ts < de) onDe(ts); }} />
      </Field>
    </>
  );
}

function SeletorPregao({ dates, value, onChange }) {
  // hooks sempre antes de qualquer return condicional
  const validos = useMemo(() => new Set(dates || []), [dates]);
  if (!dates || dates.length === 0) return null;
  const idx = dates.indexOf(value);

  const passo = (delta) => {
    const i = dates.indexOf(value);
    if (i < 0) return;
    const j = Math.min(dates.length - 1, Math.max(0, i + delta));
    onChange(dates[j]);
  };

  const seta = {
    ...btnStyle, minWidth: 34, padding: "7px 0", textAlign: "center",
    color: T.dim, fontSize: 15, lineHeight: 1,
  };

  return (
    <div style={{ display: "flex", gap: 6, alignItems: "stretch" }}>
      <button onClick={() => passo(-1)} disabled={idx <= 0}
        style={{ ...seta, opacity: idx <= 0 ? 0.35 : 1 }}
        title="pregão anterior">‹</button>
      <SeletorCalendario
        modo="dia"
        valorTs={value}
        minTs={dates[0]}
        maxTs={dates[dates.length - 1]}
        diasValidos={validos}
        onEscolher={onChange}
      />
      <button onClick={() => passo(1)} disabled={idx < 0 || idx >= dates.length - 1}
        style={{ ...seta, opacity: idx < 0 || idx >= dates.length - 1 ? 0.35 : 1 }}
        title="pregão seguinte">›</button>
    </div>
  );
}

/* Pregão regular da B3: dias úteis, 10:00 → 18:00 (horário de Brasília).
   Fora dessa faixa não existe intraday para buscar — o que vale é o
   COTAHIST. Feriado de bolsa não entra aqui: nesse caso o Yahoo
   simplesmente não devolve negócio do dia e a busca fica sem efeito. */
export function pregaoAberto(agora = new Date()) {
  const brt = new Date(agora.toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
  const dow = brt.getDay();
  if (dow === 0 || dow === 6) return false;
  const min = brt.getHours() * 60 + brt.getMinutes();
  return min >= 10 * 60 && min < 18 * 60;
}

/* ============================================================
   v30 — INDICADOR DA NUVEM
   Fica no cabeçalho. Clique abre o painel (nada abre sozinho).
   ============================================================ */
function useNuvem() {
  const [s, setS] = useState(() => (typeof window !== "undefined" && window.__nuvem ? window.__nuvem.estado() : null));
  useEffect(() => {
    if (typeof window === "undefined" || !window.__nuvem) return undefined;
    return window.__nuvem.assinar(setS);
  }, []);
  return s;
}

function fmtQuando(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d)) return "—";
  return d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function NuvemStatus() {
  const s = useNuvem();
  const [aberto, setAberto] = useState(false);
  const [msg, setMsg] = useState(null);
  const [ocupado, setOcupado] = useState(false);
  const arqRef = useRef(null);
  if (!s) return null;
  const nuvem = window.__nuvem;

  const cor = s.fase === "ok" ? T.up : s.fase === "offline" ? T.down : T.amber;
  const rotulo =
    s.fase === "iniciando" ? "☁ conectando…"
    : s.fase === "enviando" ? "☁ enviando…"
    : s.fase === "offline" ? `⚠ sem nuvem${s.pendentes ? ` · ${s.pendentes} pendente(s)` : ""}`
    : `☁ nuvem ok${s.conflitos.length ? " · ver aviso" : ""}`;

  const baixar = () => {
    const obj = nuvem.montarBackup();
    const blob = new Blob([JSON.stringify(obj, null, 1)], { type: "application/json" });
    const a = document.createElement("a");
    const d = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }).replace(/-/g, "");
    a.href = URL.createObjectURL(blob);
    a.download = `leilao-overnight-backup-${d}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    setMsg("Backup baixado.");
  };
  const restaurarArquivo = (file) => {
    if (!file) return;
    const r = new FileReader();
    r.onload = async () => {
      setOcupado(true);
      try {
        const ok = await nuvem.restaurar(JSON.parse(r.result));
        if (ok) window.location.reload();
        else setMsg("Restaurado neste aparelho; sobe para a nuvem quando a conexão voltar.");
      } catch (e) { setMsg("Arquivo inválido: " + (e.message || e)); }
      finally { setOcupado(false); }
    };
    r.readAsText(file);
  };
  const usarDaqui = async () => {
    setOcupado(true);
    const ok = await nuvem.usarDesteAparelho();
    setOcupado(false);
    if (ok) window.location.reload();
    else setMsg("Sem conexão agora — tente de novo em instantes.");
  };
  const aviso = s.alteradoFora || s.recarregar;

  return (
    <>
      {aviso && (
        <div style={{
          position: "fixed", top: 0, left: 0, right: 0, zIndex: 60, background: T.amber, color: "#1a1204",
          padding: "8px 14px", display: "flex", gap: 12, alignItems: "center", justifyContent: "center",
          flexWrap: "wrap", fontFamily: T.sans, fontSize: 13, fontWeight: 600,
        }}>
          <span>
            {s.recarregar
              ? "Sua alteração foi combinada com a de outro aparelho. Recarregue para ver a versão completa."
              : "Outro aparelho alterou os dados. Recarregue para ver a versão atual."}
          </span>
          <button onClick={() => window.location.reload()}
            style={{ ...btnStyle, background: "#1a1204", color: T.amber, borderColor: "#1a1204", fontWeight: 700 }}>
            Recarregar
          </button>
        </div>
      )}
      <span style={{ position: "relative", display: "inline-block" }}>
        <button onClick={() => { setAberto((v) => !v); setMsg(null); }}
          style={{ ...btnStyle, padding: "3px 9px", fontSize: 11, color: cor, borderColor: cor }}>
          {rotulo}
        </button>
        {aberto && (
          <div style={{
            position: "absolute", top: "calc(100% + 6px)", left: 0, zIndex: 50, width: 340, maxWidth: "88vw",
            background: T.panel, border: `1px solid ${T.line}`, borderRadius: 8, padding: 14,
            boxShadow: "0 10px 30px rgba(0,0,0,.45)", fontFamily: T.sans, fontSize: 13, color: T.text, lineHeight: 1.45, fontWeight: 400, letterSpacing: 0, textAlign: "left",
          }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <b style={{ color: T.amber, fontFamily: T.mono, fontSize: 12, letterSpacing: 1 }}>DADOS NA NUVEM</b>
              <button onClick={() => setAberto(false)} style={{ ...btnStyle, padding: "1px 8px" }}>×</button>
            </div>
            <div style={{ color: T.dim, marginBottom: 10 }}>
              Grupos, itens, cesta padrão, carteira, benchmarks e ajustes ficam guardados num lugar só e
              aparecem em qualquer aparelho que abrir o app. O acesso é compartilhado: quem abre o link vê e altera os mesmos dados.
            </div>
            <div style={{ fontFamily: T.mono, fontSize: 12, marginBottom: 10 }}>
              <div>situação: <span style={{ color: cor }}>{s.fase === "ok" ? "sincronizado" : s.fase === "offline" ? "sem conexão" : s.fase}</span></div>
              <div>última conexão: {fmtQuando(s.ultima)}</div>
              {s.pendentes > 0 && <div style={{ color: T.amber }}>{s.pendentes} alteração(ões) guardada(s) neste aparelho, aguardando envio</div>}
              {s.erro && s.fase === "offline" && <div style={{ color: T.down }}>{s.erro}</div>}
            </div>

            {s.conflitos.length > 0 && (
              <div style={{ border: `1px solid ${T.amber}`, borderRadius: 6, padding: 10, marginBottom: 10, background: T.amberSoft }}>
                <div style={{ marginBottom: 6 }}>
                  Na primeira conexão deste aparelho, estes itens já existiam na nuvem com valor diferente. Ficou o da nuvem:
                </div>
                <ul style={{ margin: "0 0 8px 18px", padding: 0 }}>
                  {s.conflitos.map((k) => <li key={k}>{rotuloChaveNuvem(k)}</li>)}
                </ul>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button disabled={ocupado} onClick={usarDaqui} style={{ ...btnStyle, color: T.amber, borderColor: T.amber }}>
                    Usar a versão deste aparelho
                  </button>
                  <button disabled={ocupado} onClick={() => nuvem.descartarConflitos()} style={btnStyle}>
                    Manter a da nuvem
                  </button>
                </div>
              </div>
            )}

            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button onClick={baixar} style={btnStyle}>Baixar backup</button>
              <button disabled={ocupado} onClick={() => arqRef.current && arqRef.current.click()} style={btnStyle}>Restaurar backup…</button>
              <button onClick={() => nuvem.verificar()} style={btnStyle}>Verificar agora</button>
              <input ref={arqRef} type="file" accept=".json,application/json" style={{ display: "none" }}
                onChange={(e) => { restaurarArquivo(e.target.files?.[0]); e.target.value = ""; }} />
            </div>
            {msg && <div style={{ marginTop: 8, color: T.dim }}>{msg}</div>}
          </div>
        )}
      </span>
    </>
  );
}

function AuctionClock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  const brt = new Date(now.toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
  const target = new Date(brt); target.setHours(17, 55, 0, 0);
  const diff = target - brt;
  const dow = brt.getDay();
  const isWeekend = dow === 0 || dow === 6;
  let msg, urgent = false;
  if (isWeekend) msg = "mercado fechado";
  else if (diff > 0 && diff < 8 * 3600e3) {
    const hh = Math.floor(diff / 3600e3), mm = Math.floor((diff % 3600e3) / 60e3), ss = Math.floor((diff % 60e3) / 1e3);
    msg = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")} para o leilão`;
    urgent = diff < 45 * 60e3;
  } else msg = "fora da janela do leilão";
  return (
    <div style={{
      display: "flex", alignItems: "center", gap: 8, fontFamily: T.mono, fontSize: 13,
      color: urgent ? T.amber : T.dim, padding: "6px 14px", borderRadius: 999,
      border: `1px solid ${urgent ? T.amber : T.line}`, background: urgent ? T.amberSoft : "transparent",
    }}>
      <span style={{
        width: 7, height: 7, borderRadius: 99, background: urgent ? T.amber : T.faint,
        boxShadow: urgent ? `0 0 8px ${T.amber}` : "none",
      }} />
      {msg}
    </div>
  );
}

/* Quanto do pregão já passou. A máxima e a mínima do dia — que alimentam o
   IBS, o RSI e o range — só terminam de se formar no fim da tarde. Puxar
   cotação às 11h dá um ranking construído sobre meia faixa. */
function maturidadePregao(agora = new Date()) {
  const brt = new Date(agora.toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
  const dow = brt.getDay();
  if (dow === 0 || dow === 6) return { aberto: false, pct: 1, minutosParaLeilao: null };
  const min = brt.getHours() * 60 + brt.getMinutes();
  const ABRE = 10 * 60, LEILAO = 17 * 60 + 55;
  if (min < ABRE) return { aberto: false, pct: 0, minutosParaLeilao: LEILAO - min, antesDaAbertura: true };
  if (min >= LEILAO) return { aberto: false, pct: 1, minutosParaLeilao: 0 };
  return {
    aberto: true,
    pct: (min - ABRE) / (LEILAO - ABRE),
    minutosParaLeilao: LEILAO - min,
  };
}

/* ---------- carteira: editor compartilhado (Comparar + Mês a mês) ---------- */
/* v18 — `titulo` e `nu` para o editor poder ser reaproveitado dentro de outro
   painel (a cesta padrão do RESULTADOS) sem virar caixa dentro de caixa. */
function CarteiraEditor({ carteira, onChange, tickers, marked, sizing, rank,
                          titulo = "Carteira analisada", nu = false,
                          abaixoDoPiso = null, piso = null }) {
  const [novoAtivo, setNovoAtivo] = useState("");
  const [novoValor, setNovoValor] = useState("");
  const total = carteira.reduce((s, c) => s + c.valor, 0);
  const add = () => {
    const v = parseFloat(String(novoValor).replace(",", "."));
    if (!novoAtivo || !(v > 0) || carteira.some((c) => c.ativo === novoAtivo)) return;
    onChange([...carteira, { ativo: novoAtivo, valor: v }]);
    setNovoAtivo(""); setNovoValor("");
  };
  const importarMarcados = () => {
    if (!marked || marked.size === 0) return;
    const next = Array.from(marked).map((a) => ({
      ativo: a,
      valor: sizing?.alloc.get(a)?.valor ?? 100000,
    }));
    onChange(next);
  };
  const Wrap = nu ? "div" : "section";
  return (
    <Wrap style={nu ? { marginBottom: 4 } : { background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: "16px 18px", marginBottom: 20 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "baseline", marginBottom: 10 }}>
        <span style={{ fontWeight: 650, fontSize: nu ? 13.5 : 15 }}>{titulo}</span>
        <span style={{ fontFamily: T.mono, fontSize: 12, color: T.faint }}>
          {carteira.length} ativos · total R$ {fmtBRL(total)}
        </span>
        {abaixoDoPiso && carteira.some((c) => abaixoDoPiso(c.ativo)) && (
          <span style={{ fontFamily: T.mono, fontSize: 11.5, color: T.down }}>
            ▼ {carteira.filter((c) => abaixoDoPiso(c.ativo)).length} abaixo do piso de liquidez
          </span>
        )}
        <span style={{ flex: 1 }} />
        {marked && marked.size > 0 && (
          <button onClick={importarMarcados} style={{ ...btnStyle, fontSize: 11.5, color: T.up, borderColor: T.up }}>
            ★ importar {marked.size} marcados da aba Hoje
          </button>
        )}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: carteira.length ? 12 : 0 }}>
        {/* v26 — a lista separa quem está abaixo do piso de liquidez do
            cabeçalho. Continua possível escolher: a cesta é sua. */}
        <select value={novoAtivo} onChange={(e) => setNovoAtivo(e.target.value)} style={{ ...inputStyle, minWidth: 110 }}>
          <option value="">ativo…</option>
          {(() => {
            const livres = tickers.filter((t) => !carteira.some((c) => c.ativo === t));
            if (!abaixoDoPiso) return livres.map((t) => <option key={t} value={t}>{t}</option>);
            const ok = livres.filter((t) => !abaixoDoPiso(t));
            const nao = livres.filter((t) => abaixoDoPiso(t));
            return (
              <>
                <optgroup label={`passam no piso${piso != null ? ` (${fmtBRL(piso)} MM)` : ""}`}>
                  {ok.map((t) => <option key={t} value={t}>{t}</option>)}
                </optgroup>
                <optgroup label="abaixo do piso de liquidez">
                  {nao.map((t) => <option key={t} value={t}>{t}</option>)}
                </optgroup>
              </>
            );
          })()}
        </select>
        <input type="number" placeholder="valor (R$)" min="0" step="1000" value={novoValor}
          onChange={(e) => setNovoValor(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
          style={{ ...inputStyle, width: 130 }} />
        <button onClick={add} style={{ ...btnStyle, color: T.amber, borderColor: T.amber }}>+ adicionar</button>
        {carteira.length > 0 && (
          <button onClick={() => onChange([])} style={{ ...btnStyle, color: T.faint, fontSize: 11.5 }}>limpar carteira</button>
        )}
      </div>
      {carteira.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          {carteira.map((c) => (
            <span key={c.ativo} style={{
              display: "inline-flex", alignItems: "center", gap: 8, padding: "5px 10px",
              border: `1px solid ${T.line}`, borderRadius: 6, fontFamily: T.mono, fontSize: 12,
              background: T.panelSoft,
            }}>
              <b style={{ color: T.amber }}>{c.ativo}</b>
              {abaixoDoPiso && abaixoDoPiso(c.ativo) && (
                <span title={`volume médio de 20 pregões abaixo do piso${piso != null ? ` de R$ ${fmtBRL(piso)} MM` : ""}`}
                  style={{ color: T.down, fontSize: 10.5, letterSpacing: .4 }}>▼ liq</span>
              )}
              <input type="number" value={c.valor} min="0" step="1000"
                onChange={(e) => {
                  const v = Math.max(0, +e.target.value || 0);
                  onChange(carteira.map((x) => (x.ativo === c.ativo ? { ...x, valor: v } : x)));
                }}
                style={{ ...inputStyle, width: 100, padding: "3px 6px", fontSize: 11.5 }} />
              <span style={{ color: T.faint, fontSize: 11 }}>
                {total > 0 ? Math.round((c.valor / total) * 100) + "%" : ""}
              </span>
              <button onClick={() => onChange(carteira.filter((x) => x.ativo !== c.ativo))}
                title="remover" style={{ background: "none", border: "none", color: T.down, cursor: "pointer", fontSize: 13, padding: 0 }}>×</button>
            </span>
          ))}
        </div>
      )}
    </Wrap>
  );
}

/* ---------- benchmarks: upload nomeado e linha de gestão ---------- */
function BmUploader({ onAdd }) {
  const [name, setName] = useState("");
  const ref = useRef(null);
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
      <input type="text" placeholder="nome do benchmark" value={name} maxLength={30}
        onChange={(e) => setName(e.target.value)} style={{ ...inputStyle, width: 190 }} />
      <button onClick={() => ref.current?.click()} style={{ ...btnStyle, color: T.amber, borderColor: T.amber }}>
        + carregar planilha
      </button>
      <input ref={ref} type="file" accept=".csv,.txt,.xlsx,.xls" style={{ display: "none" }}
        onChange={(e) => { const f = e.target.files?.[0]; if (f) onAdd(f, name.trim()); e.target.value = ""; setName(""); }} />
    </div>
  );
}
function BmRow({ bm, onRename, onRemove }) {
  const [editing, setEditing] = useState(false);
  const [nm, setNm] = useState(bm.name);
  const [confirm, setConfirm] = useState(false);
  const ini = bm.points[0]?.[0], fim = bm.points[bm.points.length - 1]?.[0];
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", padding: "7px 10px", border: `1px solid ${T.line}`, borderRadius: 6, fontFamily: T.mono, fontSize: 12 }}>
      {editing ? (
        <>
          <input value={nm} maxLength={30} onChange={(e) => setNm(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { onRename(bm.id, nm.trim() || bm.name); setEditing(false); } }}
            style={{ ...inputStyle, width: 180, padding: "4px 8px" }} autoFocus />
          <button onClick={() => { onRename(bm.id, nm.trim() || bm.name); setEditing(false); }}
            style={{ ...btnStyle, padding: "3px 10px", fontSize: 11, color: T.up, borderColor: T.up }}>salvar</button>
        </>
      ) : (
        <b style={{ color: T.text }}>{bm.name}</b>
      )}
      <span style={{ color: T.faint }}>{bm.points.length} pregões</span>
      {ini != null && <span style={{ color: T.faint }}>{fmtDate(ini)} → {fmtDate(fim)}</span>}
      <span style={{ flex: 1 }} />
      {!editing && (
        <button onClick={() => { setNm(bm.name); setEditing(true); }}
          style={{ ...btnStyle, padding: "3px 10px", fontSize: 11, color: T.dim }}>renomear</button>
      )}
      <button onClick={() => { if (confirm) onRemove(bm.id); else { setConfirm(true); setTimeout(() => setConfirm(false), 4000); } }}
        style={{ ...btnStyle, padding: "3px 10px", fontSize: 11, color: confirm ? T.down : T.faint, borderColor: confirm ? T.down : T.line }}>
        {confirm ? "confirmar exclusão?" : "excluir"}
      </button>
    </div>
  );
}

/* ================================ APP ================================ */
/* ============================================================
   v34 — RELATÓRIO DE OPERAÇÕES PARA IR / DARF

   Pedido do Thiago: extrair, grupo por grupo, todas as operações do mês
   (compra, quantidade, venda), com o COTAHIST como fonte oficial dos
   preços, num formato que sirva para emitir o DARF.

   Regras da Receita aplicadas (conferidas em set/2026; a MP 1.303/2025,
   que mudaria tudo para 17,5% trimestral, caducou em out/2025):
   - operação comum (swing): 15% sobre o ganho líquido do mês;
     day trade: 20%; FII: 20% (comum ou day trade);
   - isenção: ganho em AÇÕES (units incluídas) em operação comum quando o
     total VENDIDO de ações no mês fica em até R$ 20.000. Não vale para
     day trade, FII, ETF nem BDR. Mês isento com prejuízo: o prejuízo
     continua compensável;
   - custos (corretagem, emolumentos, liquidação) somam ao custo da compra
     e saem do valor da venda;
   - prejuízo compensa ganho de meses seguintes só dentro da mesma
     modalidade (comum × comum, DT × DT, FII × FII), sem prazo;
   - IRRF "dedo-duro": 0,005% sobre as vendas comuns do mês (dispensado se
     o total não passa de R$ 1,00) e 1% sobre o resultado positivo do day
     trade do dia. Abate do imposto do mês; o que sobrar abate dos meses
     seguintes do mesmo ano (o resto vai para a declaração anual);
   - DARF código 6015, período de apuração = mês da VENDA (data do pregão),
     vencimento no último dia útil do mês seguinte (31/12 não tem
     expediente bancário: vence dia 30). Abaixo de R$ 10 não se emite
     DARF: o valor soma ao do mês seguinte, até passar de R$ 10.
   - day trade = compra e venda do MESMO papel no MESMO pregão, na mesma
     corretora, em qualquer ordem. Vender de manhã o que se tinha e
     comprar de novo no leilão de fechamento é day trade. Consequência
     direta para o overnight: o mesmo papel em duas noites seguidas faz
     um day trade no dia do meio (venda da abertura × compra do
     fechamento), e a posição antiga segue com o custo antigo.
   ============================================================ */
export const IR_REGRAS = {
  aliqComum: 0.15,
  aliqDT: 0.20,
  aliqFII: 0.20,
  isencaoVendasAcoes: 20000,
  irrfComum: 0.00005,
  irrfDT: 0.01,
  irrfDispensa: 1,
  darfMinimo: 10,
  darfCodigo: "6015",
};

export const TIPOS_FISCAIS = { acao: "Ação/unit", fii: "FII", etf: "ETF", bdr: "BDR" };

/* O COTAHIST consolidado não diz se um papel terminado em 11 é unit de
   empresa (tributa como ação) ou cota de FII — o coletor aceita os dois
   (CODBDI 02 e 12). As units conhecidas ficam aqui; o resto do final 11
   é tratado como FII e marcado "presumido", para você confirmar. */
export const UNITS_CONHECIDAS = new Set([
  "ALUP11", "BPAC11", "BRBI11", "CPLE11", "ENGI11", "IGTI11", "KLBN11",
  "SANB11", "SAPR11", "TAEE11", "BIDI11", "MODL11", "PPLA11", "RNEW11",
  "SULA11", "TIET11",
]);

export function tipoFiscalPadrao(ticker) {
  const t = String(ticker || "").toUpperCase();
  const m = t.match(/^[A-Z0-9]{4}(\d{1,2})([A-Z]?)$/);
  const n = m ? +m[1] : NaN;
  if (m && !m[2] && n >= 3 && n <= 8) return { tipo: "acao", presumido: false };
  if (m && !m[2] && n === 11) {
    if (UNITS_CONHECIDAS.has(t)) return { tipo: "acao", presumido: false };
    return { tipo: "fii", presumido: true };
  }
  if (m && !m[2] && [31, 32, 33, 34, 35, 39].includes(n)) return { tipo: "bdr", presumido: false };
  return { tipo: "acao", presumido: true };
}

const IR_DIA = 86400000;
const irR2 = (v) => { const x = Math.round(v * 100) / 100; return Object.is(x, -0) ? 0 : x; };
const irIso = (ts) => new Date(ts).toISOString().slice(0, 10);

/* Páscoa (algoritmo gregoriano anônimo) — base de Carnaval, Sexta-feira
   Santa e Corpus Christi. */
function pascoaUTC(ano) {
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
  return Date.UTC(ano, mes - 1, dia);
}

/* Dias sem expediente bancário para vencimento de tributo federal:
   feriados nacionais, Carnaval, Sexta-feira Santa, Corpus Christi e 31/12
   (Res. CMN 4.880/2020). Feriado estadual/municipal não entra. */
export function feriadosBancarios(ano) {
  const s = new Set();
  for (const [m, d] of [[1, 1], [4, 21], [5, 1], [9, 7], [10, 12], [11, 2], [11, 15], [12, 25], [12, 31]])
    s.add(irIso(Date.UTC(ano, m - 1, d)));
  if (ano >= 2024) s.add(irIso(Date.UTC(ano, 10, 20)));      // Consciência Negra, nacional desde 2024
  const p = pascoaUTC(ano);
  for (const off of [-48, -47, -2, 60]) s.add(irIso(p + off * IR_DIA));
  return s;
}

export function ultimoDiaUtil(ano, mes0) {
  const fer = feriadosBancarios(ano);
  let ts = Date.UTC(ano, mes0 + 1, 0);
  for (let i = 0; i < 20; i++, ts -= IR_DIA) {
    const dow = new Date(ts).getUTCDay();
    if (dow !== 0 && dow !== 6 && !fer.has(irIso(ts))) return ts;
  }
  return ts;
}

export const ymProximo = (ym) => (ym % 100 === 12 ? (Math.floor(ym / 100) + 1) * 100 + 1 : ym + 1);
export const inicioMesTs = (ym) => Date.UTC(Math.floor(ym / 100), (ym % 100) - 1, 1);
export const fimDoMesTs = (ym) => Date.UTC(Math.floor(ym / 100), ym % 100, 0);
export function vencimentoDarf(ym) {
  const p = ymProximo(ym);
  return ultimoDiaUtil(Math.floor(p / 100), (p % 100) - 1);
}
const irYm = (ts) => { const d = new Date(ts); return d.getUTCFullYear() * 100 + (d.getUTCMonth() + 1); };

/* Pregão seguinte quando a base ainda não tem o dia (venda de hoje, antes
   de o COTAHIST sair): dia útil fora da lista de feriados da B3. */
function proximoPregaoCal(ts) {
  let t = ts + IR_DIA;
  for (let i = 0; i < 15; i++, t += IR_DIA) {
    const dow = new Date(t).getUTCDay();
    if (dow === 0 || dow === 6) continue;
    if (FERIADOS_B3.has(irIso(t))) continue;
    return t;
  }
  return null;
}

/* ------------------------------------------------------------
   1) OPERAÇÕES — uma por compra marcada (★), com preço oficial.
   Compra = fechamento do COTAHIST no pregão da compra; venda = abertura
   do COTAHIST no pregão seguinte do calendário do mercado. Sem o dado
   oficial ainda, usa o do item e marca como provisório. Quantidade: a
   mesma conta do RESULTADOS (qtd gravada; item antigo → lote do valor).
   Custos: a taxa do app (ida e volta, % da compra), metade em cada perna.
   ------------------------------------------------------------ */
export function operacoesIR(itens, ds, feePct, loteDe = () => LOTE_PADRAO) {
  const cache = new Map();
  const barra = (tk, ts) => {
    if (!ds?.byTicker || ts == null) return null;
    let m = cache.get(tk);
    if (!m) { m = new Map((ds.byTicker.get(tk) || []).map((r) => [r.ts, r])); cache.set(tk, m); }
    return m.get(ts) || null;
  };
  const eventosSoc = new Set((ds?.eventos || []).map((e) => `${e.ativo}|${e.ts}`));
  const ops = [];
  for (const it of itens || []) {
    if (!it || !it.ticker || it.dataEnvio == null) continue;
    const tamBruto = loteDe(it.ticker);
    const tam = tamBruto > 0 ? tamBruto : LOTE_PADRAO;
    const bC = barra(it.ticker, it.dataEnvio);
    const pxCompra = bC && bC.fech > 0 ? bC.fech : (it.precoEntrada > 0 ? it.precoEntrada : null);
    const fonteCompra = bC && bC.fech > 0 ? "cotahist"
      : pxCompra != null ? (it.origemPreco === "cotahist" ? "cotahist" : "provisorio") : null;
    const temQtd = it.qtd != null && Number.isFinite(it.qtd);
    const qtd = temQtd ? Math.max(0, Math.round(it.qtd))
      : (pxCompra > 0 ? lotesDe(it.valorInvestido, pxCompra, tam) * tam : 0);

    const vendaNaBase = ds?.dates ? vendaDaNoite(ds.dates, it.dataEnvio) : null;
    const tsVenda = vendaNaBase ?? proximoPregaoCal(it.dataEnvio);
    const bV = vendaNaBase != null ? barra(it.ticker, vendaNaBase) : null;
    const pxVendaOf = bV && bV.abertura > 0 ? bV.abertura : null;
    const pxVenda = pxVendaOf ?? (it.abertura > 0 ? it.abertura : null);
    const fonteVenda = pxVendaOf != null ? "cotahist"
      : pxVenda != null ? (it.origemAbertura === "cotahist" ? "cotahist" : (it.origemAbertura || "manual")) : null;

    let status = "fechada";
    if (!(qtd > 0)) status = "sem_qtd";
    else if (!(pxCompra > 0)) status = "sem_preco";
    else if (!(pxVenda > 0)) status = "aberta";

    const valorCompra = pxCompra > 0 && qtd > 0 ? irR2(qtd * pxCompra) : null;
    const custo = valorCompra != null ? irR2(valorCompra * (feePct || 0) / 100) : null;
    const custoCompra = custo != null ? irR2(custo / 2) : null;
    const custoVenda = custo != null ? irR2(custo - custoCompra) : null;
    const valorVenda = status === "fechada" ? irR2(qtd * pxVenda) : null;
    const resultado = status === "fechada" ? irR2(valorVenda - valorCompra - custo) : null;
    ops.push({
      id: it.id, ativo: it.ticker, estrategia: it.estrategiaNome || it.estrategiaId || "",
      tsCompra: it.dataEnvio, tsVenda, vendaConfirmada: vendaNaBase != null,
      qtd, lote: tam, pxCompra, pxVenda, fonteCompra, fonteVenda,
      valorCompra, valorVenda, custo, custoCompra, custoVenda, resultado, status,
      provisorio: status === "fechada" && (fonteCompra !== "cotahist" || fonteVenda !== "cotahist"),
      eventoSoc: tsVenda != null && eventosSoc.has(`${it.ticker}|${tsVenda}`),
    });
  }
  ops.sort((a, b) => (a.tsVenda ?? Infinity) - (b.tsVenda ?? Infinity)
    || a.tsCompra - b.tsCompra || a.ativo.localeCompare(b.ativo));
  return ops;
}

/* ------------------------------------------------------------
   2) APURAÇÃO FISCAL — do jeito que a Receita enxerga.
   As compras e vendas viram pernas; por papel e por pregão, a venda
   (abertura) casa primeiro com a compra do mesmo dia (fechamento): o que
   casar é DAY TRADE. O resto da venda sai da posição pelo custo médio
   (operação comum) e o resto da compra entra na posição. Depois, mês a
   mês: isenção, compensação de prejuízo por modalidade, alíquota, IRRF,
   mínimo de R$ 10 do DARF.
   `ajusteDoMes(ym)` pode trazer {custos, irrf} tirados das notas: custos
   substituem a estimativa da taxa (rateados entre as pernas do mês) e
   irrf substitui o IRRF estimado. `inicial` = {prejComum, prejDt, prejFii}
   acumulados antes do app.
   ------------------------------------------------------------ */
export function apurarIR(ops, { tipoDe = (tk) => tipoFiscalPadrao(tk).tipo, ajusteDoMes = () => null,
  inicial = null, ateYm = null } = {}) {
  const pernas = [];
  for (const o of ops || []) {
    if (o.status !== "fechada" && o.status !== "aberta") continue;
    pernas.push({ ts: o.tsCompra, ativo: o.ativo, lado: "C", qtd: o.qtd, valor: o.valorCompra, custo: o.custoCompra, op: o });
    if (o.status === "fechada")
      pernas.push({ ts: o.tsVenda, ativo: o.ativo, lado: "V", qtd: o.qtd, valor: o.valorVenda, custo: o.custoVenda, op: o });
  }

  /* custos reais das notas, quando informados, rateados pelas pernas do mês */
  const porMesPernas = new Map();
  for (const p of pernas) {
    const ym = irYm(p.ts);
    if (!porMesPernas.has(ym)) porMesPernas.set(ym, []);
    porMesPernas.get(ym).push(p);
  }
  const custosInformados = new Map();
  for (const [ym, ps] of porMesPernas) {
    const aj = ajusteDoMes(ym);
    if (!aj || !Number.isFinite(aj.custos) || aj.custos < 0) continue;
    custosInformados.set(ym, aj.custos);
    const somaEst = ps.reduce((a, p) => a + (p.custo || 0), 0);
    const somaVal = ps.reduce((a, p) => a + (p.valor || 0), 0);
    for (const p of ps) {
      const peso = somaEst > 0 ? (p.custo || 0) / somaEst : somaVal > 0 ? (p.valor || 0) / somaVal : 0;
      p.custo = aj.custos * peso;
    }
  }

  /* pernas → eventos fiscais, papel por papel, pregão por pregão */
  const porAtivo = new Map();
  for (const p of pernas) {
    if (!porAtivo.has(p.ativo)) porAtivo.set(p.ativo, []);
    porAtivo.get(p.ativo).push(p);
  }
  const eventos = [];
  const linhaDoTempo = new Map();     // ativo -> [{ts, qtd, custo}] depois de cada pregão
  for (const [ativo, lista] of porAtivo) {
    const tipo = tipoDe(ativo);
    const dias = new Map();
    for (const p of lista) {
      if (!dias.has(p.ts)) dias.set(p.ts, []);
      dias.get(p.ts).push(p);
    }
    let qPos = 0, custoPos = 0;
    const tl = [];
    for (const ts of Array.from(dias.keys()).sort((a, b) => a - b)) {
      const ps = dias.get(ts);
      const V = ps.filter((p) => p.lado === "V"), C = ps.filter((p) => p.lado === "C");
      const qV = V.reduce((a, p) => a + p.qtd, 0), vV = V.reduce((a, p) => a + p.valor, 0), cV = V.reduce((a, p) => a + p.custo, 0);
      const qC = C.reduce((a, p) => a + p.qtd, 0), vC = C.reduce((a, p) => a + p.valor, 0), cC = C.reduce((a, p) => a + p.custo, 0);
      const qDT = Math.min(qV, qC);
      if (qDT > 0) {
        const fV = qDT / qV, fC = qDT / qC;
        const valorVenda = irR2(vV * fV), custoVenda = irR2(cV * fV);
        const custoAquisicao = irR2(vC * fC + cC * fC);
        eventos.push({
          ts, ativo, tipo, modalidade: tipo === "fii" ? "fii" : "dt", dt: true, qtd: qDT,
          valorVenda, custoVenda, custoAquisicao,
          resultado: irR2(valorVenda - custoVenda - custoAquisicao),
          ops: [...V.map((p) => p.op.id), ...C.map((p) => p.op.id)],
        });
      }
      const qSw = qV - qDT;
      if (qSw > 0) {
        const fV = qSw / qV;
        const valorVenda = irR2(vV * fV), custoVenda = irR2(cV * fV);
        const qBase = Math.min(qSw, qPos);
        const medio = qPos > 0 ? custoPos / qPos : 0;
        const custoAquisicao = irR2(medio * qBase);
        qPos -= qBase; custoPos -= medio * qBase;
        eventos.push({
          ts, ativo, tipo, modalidade: tipo === "fii" ? "fii" : "comum", dt: false, qtd: qSw,
          valorVenda, custoVenda, custoAquisicao, custoMedio: medio,
          resultado: irR2(valorVenda - custoVenda - custoAquisicao),
          semPosicao: qBase < qSw,
          ops: V.map((p) => p.op.id),
        });
      }
      const qCr = qC - qDT;
      if (qCr > 0) { const fC = qCr / qC; qPos += qCr; custoPos += (vC + cC) * fC; }
      if (qPos <= 0) { qPos = 0; custoPos = 0; }
      tl.push({ ts, qtd: qPos, custo: custoPos });
    }
    linhaDoTempo.set(ativo, tl);
  }
  eventos.sort((a, b) => a.ts - b.ts || a.ativo.localeCompare(b.ativo) || (a.dt ? -1 : 1));

  /* posição em uma data: o que ficou comprado e ainda não foi vendido */
  const posicaoEm = (tsLim) => {
    const out = [];
    for (const [ativo, tl] of linhaDoTempo) {
      let ult = null;
      for (const x of tl) { if (x.ts <= tsLim) ult = x; else break; }
      if (ult && ult.qtd > 0) out.push({ ativo, tipo: tipoDe(ativo), qtd: ult.qtd, custo: irR2(ult.custo) });
    }
    return out.sort((a, b) => a.ativo.localeCompare(b.ativo));
  };

  /* agregação mensal */
  const acc = new Map();
  const mesAcc = (ym) => {
    if (!acc.has(ym)) acc.set(ym, {
      vendasAcoes: 0, vendasComuns: 0, vendasTotal: 0,
      resAcoes: 0, resOutros: 0, resDT: 0, resFII: 0, dtPorDia: new Map(), nEventos: 0,
    });
    return acc.get(ym);
  };
  for (const e of eventos) {
    const m = mesAcc(irYm(e.ts));
    m.nEventos++;
    m.vendasTotal += e.valorVenda;
    if (!e.dt) m.vendasComuns += e.valorVenda;
    else m.dtPorDia.set(e.ts, (m.dtPorDia.get(e.ts) ?? 0) + e.resultado);
    if (e.modalidade === "comum") {
      if (e.tipo === "acao") { m.vendasAcoes += e.valorVenda; m.resAcoes += e.resultado; }
      else m.resOutros += e.resultado;
    } else if (e.modalidade === "dt") m.resDT += e.resultado;
    else m.resFII += e.resultado;
  }
  for (const ym of porMesPernas.keys()) mesAcc(ym);     // mês só com compra também existe

  const ymsComDado = Array.from(acc.keys()).sort((a, b) => a - b);
  const meses = [];
  if (ymsComDado.length) {
    const ultimo = Math.max(ymsComDado[ymsComDado.length - 1], ateYm ?? 0);
    let prejComum = Math.max(0, +inicial?.prejComum || 0);
    let prejDT = Math.max(0, +inicial?.prejDt || 0);
    let prejFII = Math.max(0, +inicial?.prejFii || 0);
    let irrfSaldo = 0, darfAcum = 0, anoCorr = null;
    for (let ym = ymsComDado[0]; ym <= ultimo; ym = ymProximo(ym)) {
      const a = acc.get(ym) || null;
      const ano = Math.floor(ym / 100);
      let irrfSobraAno = null;
      if (anoCorr != null && ano !== anoCorr && irrfSaldo > 0) { irrfSobraAno = { ano: anoCorr, valor: irrfSaldo }; irrfSaldo = 0; }
      anoCorr = ano;

      const vendasAcoes = irR2(a?.vendasAcoes || 0), vendasComuns = irR2(a?.vendasComuns || 0);
      const resAcoes = irR2(a?.resAcoes || 0), resOutros = irR2(a?.resOutros || 0);
      const resDT = irR2(a?.resDT || 0), resFII = irR2(a?.resFII || 0);

      const isento = vendasAcoes <= IR_REGRAS.isencaoVendasAcoes;
      const ganhoIsento = isento && resAcoes > 0 ? resAcoes : 0;
      const resComum = irR2((ganhoIsento > 0 ? 0 : resAcoes) + resOutros);

      const compensar = (res, prej) => {
        if (res > 0) { const c = Math.min(prej, res); return { base: irR2(res - c), comp: irR2(c), prej: irR2(prej - c) }; }
        return { base: 0, comp: 0, prej: irR2(prej - res) };
      };
      const prejComumAnt = prejComum, prejDTAnt = prejDT, prejFIIAnt = prejFII;
      const cC = compensar(resComum, prejComum); prejComum = cC.prej;
      const cD = compensar(resDT, prejDT); prejDT = cD.prej;
      const cF = compensar(resFII, prejFII); prejFII = cF.prej;

      const irComum = irR2(cC.base * IR_REGRAS.aliqComum);
      const irDT = irR2(cD.base * IR_REGRAS.aliqDT);
      const irFII = irR2(cF.base * IR_REGRAS.aliqFII);
      const irDevido = irR2(irComum + irDT + irFII);

      const irrfComumBruto = vendasComuns * IR_REGRAS.irrfComum;
      const irrfComumEst = irrfComumBruto > IR_REGRAS.irrfDispensa ? irR2(irrfComumBruto) : 0;
      let irrfDTEst = 0;
      if (a) for (const v of a.dtPorDia.values()) if (v > 0) irrfDTEst += v * IR_REGRAS.irrfDT;
      irrfDTEst = irR2(irrfDTEst);
      const aj = ajusteDoMes(ym);
      const irrfInformado = aj && Number.isFinite(aj.irrf) && aj.irrf >= 0 ? irR2(aj.irrf) : null;
      const irrfMes = irrfInformado ?? irR2(irrfComumEst + irrfDTEst);
      const irrfSaldoAnt = irrfSaldo;
      const irrfDisp = irR2(irrfMes + irrfSaldo);
      const irrfUsado = irR2(Math.min(irrfDisp, irDevido));
      irrfSaldo = irR2(irrfDisp - irrfUsado);
      const aPagarMes = irR2(irDevido - irrfUsado);

      const acumAnt = darfAcum;
      const valorDarf = irR2(aPagarMes + darfAcum);
      let darf = null;
      if (valorDarf >= IR_REGRAS.darfMinimo) {
        darf = { codigo: IR_REGRAS.darfCodigo, periodo: fimDoMesTs(ym), vencimento: vencimentoDarf(ym), valor: valorDarf };
        darfAcum = 0;
      } else darfAcum = valorDarf;

      meses.push({
        ym, vazio: !a || a.nEventos === 0,
        vendasAcoes, vendasComuns, vendasTotal: irR2(a?.vendasTotal || 0),
        isento, ganhoIsento, resAcoes, resOutros, resComum, resDT, resFII,
        prejComumAnt, compComum: cC.comp, baseComum: cC.base, irComum, prejComumFim: prejComum,
        prejDTAnt, compDT: cD.comp, baseDT: cD.base, irDT, prejDTFim: prejDT,
        prejFIIAnt, compFII: cF.comp, baseFII: cF.base, irFII, prejFIIFim: prejFII,
        irDevido, irrfComumEst, irrfDTEst, irrfInformado, irrfMes, irrfSaldoAnt, irrfUsado, irrfSaldoFim: irrfSaldo,
        irrfSobraAno, aPagarMes, acumAnt, valorDarf, darf, acumFim: darfAcum,
        custosInformados: custosInformados.get(ym) ?? null,
        custosEstimados: irR2((porMesPernas.get(ym) || []).reduce((s, p) => s + (p.op[p.lado === "C" ? "custoCompra" : "custoVenda"] || 0), 0)),
      });
    }
  }
  return { eventos, meses, posicaoEm };
}

/* ------------------------------------------------------------
   3) RELATÓRIO de um grupo num período (por dia). A lista mostra as
   operações VENDIDAS entre De e Até; a apuração de cada mês tocado é
   sempre a do mês inteiro, porque o DARF é mensal.
   ------------------------------------------------------------ */
export function relatorioIR({ ops, grupo, ds, feePct, tipoDe, ajusteDoMes, inicial, de, ate, nOrganizar = 0,
  tiposInformados = {}, agora = Date.now() }) {
  const tipoFn = tipoDe || ((tk) => tipoFiscalPadrao(tk).tipo);
  const ap = apurarIR(ops, { tipoDe: tipoFn, ajusteDoMes: ajusteDoMes || (() => null), inicial, ateYm: irYm(ate) });
  const dentro = (ts) => ts != null && ts >= de && ts <= ate;
  const opsPeriodo = ops.filter((o) => o.status === "fechada" && dentro(o.tsVenda));
  const vendeDepois = ops.filter((o) => dentro(o.tsCompra) && (o.status === "aberta" || (o.status === "fechada" && o.tsVenda > ate)));
  const semDado = ops.filter((o) => (o.status === "sem_qtd" || o.status === "sem_preco") && dentro(o.tsCompra));
  const eventosPeriodo = ap.eventos.filter((e) => dentro(e.ts));
  const dtNoDia = new Set(ap.eventos.filter((e) => e.dt).map((e) => `${e.ativo}|${e.ts}`));

  const yms = [];
  for (let ym = irYm(de); ym <= irYm(ate); ym = ymProximo(ym)) yms.push(ym);
  const porYm = new Map(ap.meses.map((m) => [m.ym, m]));
  const meses = yms.map((ym) => porYm.get(ym) || { ym, vazio: true, semHistorico: true });

  const tickers = Array.from(new Set([...opsPeriodo, ...vendeDepois].map((o) => o.ativo))).sort();
  const ultimaBase = ds?.dates?.length ? ds.dates[ds.dates.length - 1] : null;

  const avisos = [];
  if (grupo?.tipo !== "reais")
    avisos.push({ nivel: "info", txt: "Grupo de simulação: os números servem para conferência. O DARF é das operações que você fez de verdade (grupo Entradas reais)." });
  const nProv = opsPeriodo.filter((o) => o.provisorio).length;
  if (nProv)
    avisos.push({ nivel: "alerta", txt: `${nProv} ${nProv === 1 ? "operação está" : "operações estão"} com preço ainda não oficial (o COTAHIST do dia não chegou). O relatório se corrige sozinho quando a base for atualizada — emita o DARF depois disso.` });
  const nEv = opsPeriodo.filter((o) => o.eventoSoc).length;
  if (nEv)
    avisos.push({ nivel: "alerta", txt: `${nEv} ${nEv === 1 ? "noite teve" : "noites tiveram"} salto de preço típico de evento societário (grupamento, desdobramento, provento). Confira quantidade e preço na nota de corretagem antes de usar o número.` });
  const nDT = eventosPeriodo.filter((e) => e.dt).length;
  if (nDT)
    avisos.push({ nivel: "alerta", txt: `Day trade: ${nDT} ${nDT === 1 ? "caso" : "casos"} de papel vendido na abertura e comprado de novo no leilão do mesmo dia. A Receita trata isso como day trade (20%, prejuízo separado), mesmo sendo duas noites de overnight.` });
  if (eventosPeriodo.some((e) => e.tipo === "fii"))
    avisos.push({ nivel: "info", txt: "Há FII no período: 20%, sem a isenção dos R$ 20 mil, e prejuízo de FII só compensa ganho de FII." });
  const presumidos = tickers.filter((t) => !(t in (tiposInformados || {})) && tipoFiscalPadrao(t).presumido);
  if (presumidos.length)
    avisos.push({ nivel: "alerta", txt: `Tipo presumido para ${presumidos.join(", ")} — confirme em “ajustes para o DARF” (unit de empresa tributa como ação; cota de fundo, como FII).`, presumidos });
  if (semDado.length)
    avisos.push({ nivel: "alerta", txt: `${semDado.length} ${semDado.length === 1 ? "compra ficou" : "compras ficaram"} de fora por falta de quantidade ou preço — acerte no grupo, na aba RESULTADOS.` });
  if (nOrganizar > 0)
    avisos.push({ nivel: "info", txt: `${nOrganizar} ${nOrganizar === 1 ? "compra está" : "compras estão"} em “A organizar”, sem grupo — não ${nOrganizar === 1 ? "entra" : "entram"} em relatório nenhum.` });
  const mesAberto = meses.find((m) => ultimaBase != null && fimDoMesTs(m.ym) > ultimaBase && inicioMesTs(m.ym) <= ultimaBase);
  if (mesAberto)
    avisos.push({ nivel: "info", txt: `${irNomeMes(mesAberto.ym)} ainda não fechou na base (último pregão: ${fmtDate(ultimaBase)}). O DARF desse mês só é definitivo depois do último pregão do mês.` });
  if (!(de === inicioMesTs(irYm(de)) && ate === fimDoMesTs(irYm(ate))))
    avisos.push({ nivel: "info", txt: "A lista mostra só as vendas entre De e Até; o quadro de cada mês é sempre o do mês inteiro, porque o DARF é mensal." });
  const semCustoReal = meses.filter((m) => !m.vazio && m.custosInformados == null);
  if (semCustoReal.length)
    avisos.push({ nivel: "info", txt: `Custos estimados pela taxa do app (${numBR(feePct || 0, 3)}% por operação, compra + venda). Para o DARF, vale o total das notas de corretagem — informe em “ajustes para o DARF”.` });

  return {
    grupo, de, ate, meses, opsPeriodo, vendeDepois, semDado, eventosPeriodo, dtNoDia, tickers, avisos,
    posicaoFim: ap.posicaoEm(ate), posicaoEm: ap.posicaoEm, feePct, tipoDe: tipoFn,
    ultimaBase, geradoEm: agora,
  };
}

export const irNomeMes = (ym) => `${MESES_LONGOS[(ym % 100) - 1]}/${Math.floor(ym / 100)}`;
export const irMesCurto = (ym) => `${MESES_CURTOS[(ym % 100) - 1]}/${Math.floor(ym / 100)}`;

/* Por que não há DARF num mês — a frase que aparece no lugar do valor. */
export function motivoSemDarf(m) {
  if (m.vazio) return "sem vendas no mês";
  if (m.valorDarf > 0 && m.valorDarf < IR_REGRAS.darfMinimo)
    return `R$ ${fmtBRL(m.valorDarf, 2)} a pagar, abaixo do mínimo de R$ 10 — soma ao DARF do mês seguinte`;
  if (m.irDevido > 0 && m.aPagarMes === 0) return "o IRRF retido cobriu o imposto do mês";
  if (m.ganhoIsento > 0 && m.irDevido === 0) return "ganho isento: vendas de ações no mês até R$ 20 mil";
  const prej = (m.prejComumFim || 0) + (m.prejDTFim || 0) + (m.prejFIIFim || 0);
  if (m.resComum <= 0 && m.resDT <= 0 && m.resFII <= 0)
    return prej > 0 ? `resultado negativo — R$ ${fmtBRL(prej, 2)} de prejuízo fica para compensar` : "resultado zero";
  if (m.irDevido === 0 && prej >= 0) return "o ganho foi todo compensado com prejuízo de meses anteriores";
  return "nada a pagar";
}

/* ------------------------------------------------------------
   4) PLANILHA (.xlsx) — datas como número de série do Excel (não sofre
   com fuso) e valores em R$ com duas casas.
   ------------------------------------------------------------ */
const irSerial = (ts) => ts / IR_DIA + 25569;
function irFormatar(ws, fmtPorCol, linIni, linFim) {
  for (const [c, z] of Object.entries(fmtPorCol)) {
    for (let r = linIni; r <= linFim; r++) {
      const ref = XLSX.utils.encode_cell({ r, c: +c });
      if (ws[ref] && typeof ws[ref].v === "number") ws[ref].z = z;
    }
  }
}
const IR_Z_RS = "#,##0.00";
const IR_Z_DATA = "dd/mm/yyyy";
const IR_Z_PRECO = "#,##0.00";

export function montarPlanilhaIR(rel) {
  const wb = XLSX.utils.book_new();
  const nomeG = rel.grupo?.nome ?? "—";
  const periodo = `${fmtDate(rel.de)} a ${fmtDate(rel.ate)}`;
  const gerado = new Date(rel.geradoEm).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
  const mesesCom = rel.meses.filter((m) => !m.semHistorico);

  /* ---- RESUMO ---- */
  const r = [
    ["Leilão Overnight — relatório de operações para IR (DARF)"],
    ["Grupo", nomeG],
    ["Operações vendidas entre", periodo],
    ["Gerado em", gerado],
    ["Preços", "COTAHIST da B3: compra = fechamento do pregão da compra; venda = abertura do pregão seguinte"],
    ["Custos", `taxa do app (${numBR(rel.feePct || 0, 3)}% por operação, compra + venda) — ou o total das notas, quando informado`],
    [],
    ["DARF — código 6015 (IRPF — ganhos líquidos em operações em bolsa)"],
    ["Mês", "Período de apuração", "Vencimento", "Valor (R$)", "Situação"],
  ];
  const linDarfIni = r.length;
  for (const m of mesesCom) {
    if (m.darf) r.push([irNomeMes(m.ym), irSerial(m.darf.periodo), irSerial(m.darf.vencimento), m.darf.valor, "emitir DARF"]);
    else r.push([irNomeMes(m.ym), irSerial(fimDoMesTs(m.ym)), "", "", motivoSemDarf(m)]);
  }
  const linDarfFim = r.length - 1;
  r.push([]);
  r.push(["Apuração do mês (R$)", ...mesesCom.map((m) => irMesCurto(m.ym))]);
  const linApIni = r.length;
  const L = (rot, f) => r.push([rot, ...mesesCom.map((m) => f(m) ?? 0)]);
  L("Vendas de ações — operações comuns", (m) => m.vendasAcoes);
  r.push(["Isenção de R$ 20 mil (ações)", ...mesesCom.map((m) => (m.vazio ? "—" : m.isento ? (m.ganhoIsento > 0 ? "sim — ganho isento" : "vendas até R$ 20 mil") : "não — vendas acima de R$ 20 mil"))]);
  L("Resultado — ações (comum)", (m) => m.resAcoes);
  L("Resultado — ETF/BDR (comum)", (m) => m.resOutros);
  L("Ganho isento (vai para Rendimentos Isentos)", (m) => m.ganhoIsento);
  L("Resultado tributável — operações comuns", (m) => m.resComum);
  L("Prejuízo comum de meses anteriores", (m) => m.prejComumAnt);
  L("Prejuízo comum compensado no mês", (m) => m.compComum);
  L("Base de cálculo — comum", (m) => m.baseComum);
  L("IR operações comuns (15%)", (m) => m.irComum);
  L("Resultado — day trade", (m) => m.resDT);
  L("Prejuízo de day trade anterior", (m) => m.prejDTAnt);
  L("Base de cálculo — day trade", (m) => m.baseDT);
  L("IR day trade (20%)", (m) => m.irDT);
  L("Resultado — FII", (m) => m.resFII);
  L("Prejuízo de FII anterior", (m) => m.prejFIIAnt);
  L("Base de cálculo — FII", (m) => m.baseFII);
  L("IR FII (20%)", (m) => m.irFII);
  L("IR devido no mês", (m) => m.irDevido);
  L("IRRF do mês", (m) => m.irrfMes);
  r.push(["Origem do IRRF", ...mesesCom.map((m) => (m.vazio ? "—" : m.irrfInformado != null ? "notas (informado)" : "estimado pelo app"))]);
  L("Saldo de IRRF de meses anteriores", (m) => m.irrfSaldoAnt);
  L("IRRF abatido", (m) => m.irrfUsado);
  L("Imposto a pagar do mês", (m) => m.aPagarMes);
  L("Valores abaixo de R$ 10 vindos de meses anteriores", (m) => m.acumAnt);
  L("Valor do DARF", (m) => (m.darf ? m.darf.valor : 0));
  L("Fica para o mês seguinte (abaixo de R$ 10)", (m) => m.acumFim);
  L("Saldo de IRRF para os meses seguintes", (m) => m.irrfSaldoFim);
  L("Prejuízo a compensar no fim do mês — comum", (m) => m.prejComumFim);
  L("Prejuízo a compensar no fim do mês — day trade", (m) => m.prejDTFim);
  L("Prejuízo a compensar no fim do mês — FII", (m) => m.prejFIIFim);
  r.push(["Custos usados", ...mesesCom.map((m) => (m.vazio ? "—" : m.custosInformados != null ? `notas: R$ ${fmtBRL(m.custosInformados, 2)}` : `estimados: R$ ${fmtBRL(m.custosEstimados, 2)}`))]);
  const linApFim = r.length - 1;
  const wsR = XLSX.utils.aoa_to_sheet(r);
  wsR["!cols"] = [{ wch: 50 }, ...mesesCom.map(() => ({ wch: 20 }))];
  irFormatar(wsR, { 1: IR_Z_DATA, 2: IR_Z_DATA, 3: IR_Z_RS }, linDarfIni, linDarfFim);
  const fmtAp = {};
  for (let c = 1; c <= mesesCom.length; c++) fmtAp[c] = IR_Z_RS;
  irFormatar(wsR, fmtAp, linApIni, linApFim);
  XLSX.utils.book_append_sheet(wb, wsR, "RESUMO");

  /* ---- OPERAÇÕES ---- */
  const cab = ["Compra (pregão)", "Venda (pregão)", "Ativo", "Tipo", "Estratégia", "Quantidade",
    "Preço compra (fech.)", "Valor compra", "Preço venda (abert.)", "Valor venda", "Custos", "Resultado líquido",
    "Mês do IR", "Modalidade", "Fonte dos preços", "Observação"];
  const o = [cab];
  for (const x of rel.opsPeriodo) {
    const obs = [];
    if (rel.dtNoDia.has(`${x.ativo}|${x.tsVenda}`)) obs.push("venda casada com compra do mesmo dia (day trade)");
    if (rel.dtNoDia.has(`${x.ativo}|${x.tsCompra}`)) obs.push("compra casada com venda do mesmo dia (day trade)");
    if (x.eventoSoc) obs.push("possível evento societário — conferir nota");
    o.push([
      irSerial(x.tsCompra), irSerial(x.tsVenda), x.ativo, TIPOS_FISCAIS[rel.tipoDe(x.ativo)] || "—", x.estrategia, x.qtd,
      x.pxCompra, x.valorCompra, x.pxVenda, x.valorVenda, x.custo, x.resultado,
      irMesCurto(irYm(x.tsVenda)),
      obs.some((s) => s.includes("day trade")) ? "comum + day trade" : (rel.tipoDe(x.ativo) === "fii" ? "FII" : "comum"),
      x.provisorio ? "provisório (sem COTAHIST)" : "COTAHIST",
      obs.join("; "),
    ]);
  }
  const nOps = rel.opsPeriodo.length;
  o.push(["TOTAL", "", "", "", "", rel.opsPeriodo.reduce((a, x) => a + x.qtd, 0), "",
    irR2(rel.opsPeriodo.reduce((a, x) => a + x.valorCompra, 0)), "",
    irR2(rel.opsPeriodo.reduce((a, x) => a + x.valorVenda, 0)),
    irR2(rel.opsPeriodo.reduce((a, x) => a + x.custo, 0)),
    irR2(rel.opsPeriodo.reduce((a, x) => a + x.resultado, 0)), "", "", "", ""]);
  if (rel.vendeDepois.length) {
    o.push([]);
    o.push(["Comprado no período e vendido depois — entra no mês da venda"]);
    o.push(["Compra (pregão)", "Venda (pregão)", "Ativo", "Tipo", "Estratégia", "Quantidade", "Preço compra (fech.)", "Valor compra", "Situação"]);
    for (const x of rel.vendeDepois)
      o.push([irSerial(x.tsCompra), x.tsVenda != null ? irSerial(x.tsVenda) : "", x.ativo, TIPOS_FISCAIS[rel.tipoDe(x.ativo)] || "—",
        x.estrategia, x.qtd, x.pxCompra, x.valorCompra, x.status === "aberta" ? "venda ainda sem preço" : "vendida depois do período"]);
  }
  const wsO = XLSX.utils.aoa_to_sheet(o);
  wsO["!cols"] = [11, 11, 9, 10, 22, 10, 12, 14, 12, 14, 10, 14, 10, 17, 22, 40].map((wch) => ({ wch }));
  irFormatar(wsO, { 0: IR_Z_DATA, 1: IR_Z_DATA, 6: IR_Z_PRECO, 7: IR_Z_RS, 8: IR_Z_PRECO, 9: IR_Z_RS, 10: IR_Z_RS, 11: IR_Z_RS }, 1, nOps + 1);
  if (rel.vendeDepois.length) irFormatar(wsO, { 0: IR_Z_DATA, 1: IR_Z_DATA, 6: IR_Z_PRECO, 7: IR_Z_RS }, nOps + 5, o.length - 1);
  XLSX.utils.book_append_sheet(wb, wsO, "OPERAÇÕES");

  /* ---- APURAÇÃO FISCAL (como a Receita enxerga) ---- */
  const f = [["Pregão", "Ativo", "Tipo", "Modalidade", "Quantidade", "Valor de venda", "Custos da venda",
    "Custo de aquisição (com custos)", "Resultado", "Mês do IR"]];
  for (const e of rel.eventosPeriodo)
    f.push([irSerial(e.ts), e.ativo, TIPOS_FISCAIS[e.tipo] || e.tipo,
      e.dt ? (e.tipo === "fii" ? "FII — day trade" : "day trade") : (e.tipo === "fii" ? "FII — comum" : "comum"),
      e.qtd, e.valorVenda, e.custoVenda, e.custoAquisicao, e.resultado, irMesCurto(irYm(e.ts))]);
  const wsF = XLSX.utils.aoa_to_sheet(f);
  wsF["!cols"] = [11, 9, 10, 17, 10, 14, 13, 18, 13, 10].map((wch) => ({ wch }));
  irFormatar(wsF, { 0: IR_Z_DATA, 5: IR_Z_RS, 6: IR_Z_RS, 7: IR_Z_RS, 8: IR_Z_RS }, 1, f.length - 1);
  XLSX.utils.book_append_sheet(wb, wsF, "APURAÇÃO FISCAL");

  /* ---- DECLARAÇÃO ANUAL ---- */
  const d = [
    ["Para a declaração anual (IRPF) — ficha Renda Variável, mês a mês"],
    ["Mês", "Operações comuns — mercado à vista (resultado)", "Day trade — mercado à vista (resultado)",
      "IRRF operações comuns (0,005%)", "IRRF day trade (1%)", "FII — resultado", "Ganho isento (Rendimentos Isentos)", "Imposto pago (DARF 6015)"],
  ];
  for (const m of mesesCom) {
    if (m.vazio) continue;
    d.push([irNomeMes(m.ym), m.resComum, m.resDT,
      m.irrfInformado != null ? "" : m.irrfComumEst, m.irrfInformado != null ? "" : m.irrfDTEst,
      m.resFII, m.ganhoIsento, m.darf ? m.darf.valor : 0]);
  }
  const linDecFim = d.length - 1;
  const inclui3112 = [];
  for (let ano = new Date(rel.de).getUTCFullYear(); ano <= new Date(rel.ate).getUTCFullYear(); ano++) {
    const t = Date.UTC(ano, 11, 31);
    if (t >= rel.de && t <= rel.ate) inclui3112.push(ano);
  }
  for (const ano of inclui3112) {
    const pos = rel.posicaoEm(Date.UTC(ano, 11, 31));
    d.push([]);
    d.push([`Bens e Direitos em 31/12/${ano} — posição comprada no último pregão e vendida no ano seguinte (pelo custo)`]);
    if (!pos.length) d.push(["nenhuma posição aberta em 31/12 neste grupo"]);
    else {
      d.push(["Ativo", "Tipo", "Quantidade", "Custo de aquisição (R$)", "Grupo/código"]);
      for (const x of pos) d.push([x.ativo, TIPOS_FISCAIS[x.tipo] || x.tipo, x.qtd, x.custo, x.tipo === "fii" ? "07 — 03 (FII)" : "03 — 01 (ações)"]);
    }
  }
  d.push([]);
  d.push(["Mês com IRRF informado das notas: use o valor das notas nas colunas de IRRF."]);
  d.push(["Mês com vendas de ações até R$ 20 mil e lucro: o ganho vai em Rendimentos Isentos e Não Tributáveis (código 20), não na ficha de Renda Variável."]);
  const wsD = XLSX.utils.aoa_to_sheet(d);
  wsD["!cols"] = [{ wch: 26 }, ...Array(7).fill({ wch: 22 })];
  irFormatar(wsD, { 1: IR_Z_RS, 2: IR_Z_RS, 3: IR_Z_RS, 4: IR_Z_RS, 5: IR_Z_RS, 6: IR_Z_RS, 7: IR_Z_RS }, 2, linDecFim);
  XLSX.utils.book_append_sheet(wb, wsD, "DECLARAÇÃO ANUAL");

  /* ---- PREMISSAS ---- */
  const p = [["Como o app chega nos números — e o que conferir"], ...IR_PREMISSAS.map((t) => [t])];
  const wsP = XLSX.utils.aoa_to_sheet(p);
  wsP["!cols"] = [{ wch: 130 }];
  XLSX.utils.book_append_sheet(wb, wsP, "PREMISSAS");
  return wb;
}

export const IR_PREMISSAS = [
  "1. Cada compra marcada em ★ acompanhar é uma operação: compra no leilão de fechamento do pregão da compra e venda no leilão de abertura do pregão seguinte.",
  "2. Preços oficiais do COTAHIST (B3): fechamento do dia da compra e abertura do dia da venda. Sem o COTAHIST do dia, o relatório usa o preço do item e marca como provisório.",
  "3. A operação conta no mês da VENDA (data do pregão). Comprou no último pregão do mês e vendeu no mês seguinte: entra no mês seguinte.",
  "4. Alíquotas: 15% operação comum, 20% day trade, 20% FII. Isenção só para ganho em ações (units incluídas) em operação comum, com vendas de ações no mês até R$ 20 mil.",
  "5. Day trade é compra e venda do mesmo papel no mesmo pregão, na mesma corretora, em qualquer ordem. O mesmo papel em duas noites seguidas gera day trade no dia do meio.",
  "6. Custos somam ao custo da compra e saem do valor da venda. Sem os custos das notas, o app usa a taxa informada em CONFIGURAÇÕES (compra + venda), metade em cada perna.",
  "7. Prejuízo compensa ganho futuro só na mesma modalidade (comum, day trade, FII) e não prescreve. Prejuízo de antes do app entra em “ajustes para o DARF”.",
  "8. IRRF estimado: 0,005% das vendas comuns do mês (dispensado até R$ 1,00) e 1% do resultado positivo de day trade do dia. Vale o que está nas notas.",
  "9. DARF: código 6015, período de apuração = último dia do mês, vencimento no último dia útil do mês seguinte (31/12 não conta). Abaixo de R$ 10, soma ao mês seguinte.",
  "10. O relatório só enxerga o grupo escolhido. Se houver outras vendas no mesmo CPF (outra corretora, outro grupo, posição de longo prazo no mesmo papel), o DARF é da soma de tudo e o custo médio considera a posição inteira.",
  "11. Operações feitas por um clube de investimento (CNPJ do clube) não geram DARF para o cotista: o IR é retido pelo administrador no resgate das cotas.",
  "12. A nota de corretagem é o documento legal: guarde as notas e o comprovante do DARF por pelo menos 5 anos. Pagamento em atraso: gere o DARF com multa e juros no Sicalc.",
];

export function nomeArquivoIR(rel) {
  const slug = String(rel.grupo?.nome || "grupo").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "grupo";
  const iso = (ts) => new Date(ts).toISOString().slice(0, 10);
  const ymD = irYm(rel.de);
  const mesCheio = irYm(rel.ate) === ymD && rel.de === inicioMesTs(ymD) && rel.ate === fimDoMesTs(ymD);
  return `ir-overnight_${slug}_${mesCheio ? iso(rel.de).slice(0, 7) : `${iso(rel.de)}_a_${iso(rel.ate)}`}`;
}

/* ============================================================
   v34 — RELATÓRIO DE IR / DARF: a seção da aba RESULTADOS
   Um bloco só, no fim da aba: escolhe o grupo e o período (mês, ano ou
   De/Até por dia), mostra o DARF de cada mês e as operações, e exporta em
   Excel ou imprime/salva em PDF. Explicação só abre no clique.
   ============================================================ */
const irRS = (v) => (v == null || !Number.isFinite(v) ? "—" : `R$ ${fmtBRL(v, 2)}`);
const irCor = (v) => (v == null || !Number.isFinite(v) || Math.abs(v) < 0.005 ? T.dim : v > 0 ? T.up : T.down);

/* campo de valor em R$: aceita 1234,56 · 1.234,56 · 1234.56; grava ao sair */
function CampoValorIR({ valor, onCommit, placeholder, largura = 118, rotulo }) {
  const [txt, setTxt] = useState(valor != null ? String(valor).replace(".", ",") : "");
  useEffect(() => { setTxt(valor != null ? String(valor).replace(".", ",") : ""); }, [valor]);
  const gravar = () => {
    const limpo = txt.trim().replace(/\s|R\$/g, "");
    if (limpo === "") { if (valor != null) onCommit(null); return; }
    const n = parseFloat(limpo.includes(",") ? limpo.replace(/\./g, "").replace(",", ".") : limpo);
    if (Number.isFinite(n) && n >= 0) { const v = Math.round(n * 100) / 100; if (v !== valor) onCommit(v); }
    else setTxt(valor != null ? String(valor).replace(".", ",") : "");
  };
  return (
    <input type="text" inputMode="decimal" value={txt} placeholder={placeholder} aria-label={rotulo}
      onChange={(e) => setTxt(e.target.value)} onBlur={gravar}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
      style={{ ...inputStyle, width: largura, minWidth: 0, textAlign: "right", padding: "5px 8px", fontSize: 12.5 }} />
  );
}

function LinhaIR({ rot, val, cor, nota, forte }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "5px 0",
      borderBottom: `1px dashed ${T.line}`, alignItems: "baseline" }}>
      <span style={{ fontSize: 12, color: T.dim }}>
        {rot}
        {nota && <span style={{ display: "block", fontSize: 10.5, color: T.faint, marginTop: 1 }}>{nota}</span>}
      </span>
      <span style={{ fontFamily: T.mono, fontSize: forte ? 13.5 : 12.5, color: cor || T.text, fontWeight: forte ? 650 : 400, whiteSpace: "nowrap" }}>
        {val}
      </span>
    </div>
  );
}

function CartaoMesIR({ m }) {
  const [copiado, setCopiado] = useState(false);
  if (m.semHistorico) {
    return (
      <div style={{ border: `1px solid ${T.line}`, borderRadius: 8, padding: "12px 14px" }}>
        <div style={{ fontWeight: 600, fontSize: 13.5 }}>{irNomeMes(m.ym)}</div>
        <div style={{ fontSize: 12, color: T.faint, marginTop: 4 }}>Nenhuma operação deste grupo até aqui.</div>
      </div>
    );
  }
  const copiar = async () => {
    try { await navigator.clipboard.writeText(fmtBRL(m.darf.valor, 2)); setCopiado(true); setTimeout(() => setCopiado(false), 1600); }
    catch (e) { /* sem área de transferência: o valor está na tela */ }
  };
  const temDT = m.resDT !== 0 || m.prejDTAnt > 0;
  const temFII = m.resFII !== 0 || m.prejFIIAnt > 0;
  const prejFim = m.prejComumFim + m.prejDTFim + m.prejFIIFim;
  return (
    <div style={{ border: `1px solid ${m.darf ? T.amber : T.line}`, borderRadius: 8, overflow: "hidden" }}>
      <div style={{ padding: "11px 14px", display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center",
        justifyContent: "space-between", background: m.darf ? T.amberSoft : "transparent" }}>
        <span style={{ fontWeight: 650, fontSize: 14 }}>{irNomeMes(m.ym)}</span>
        {m.darf ? (
          <span style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span style={{ fontFamily: T.mono, fontSize: 11, color: T.dim }}>
              DARF 6015 · apuração {fmtDate(m.darf.periodo)} · vence {fmtDate(m.darf.vencimento)}
            </span>
            <b style={{ fontFamily: T.mono, fontSize: 16, color: T.amber }}>{irRS(m.darf.valor)}</b>
            <button onClick={copiar} style={{ ...btnStyle, padding: "3px 9px", fontSize: 11, color: T.dim }}
              title="copia o valor para colar no Sicalc">{copiado ? "copiado ✓" : "copiar valor"}</button>
          </span>
        ) : (
          <span style={{ fontSize: 12, color: T.faint }}>Sem DARF — {motivoSemDarf(m)}</span>
        )}
      </div>
      {!m.vazio && (
        <div style={{ padding: "4px 14px 10px", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(290px, 1fr))", columnGap: 28 }}>
          <div>
            <LinhaIR rot="Vendas de ações (operações comuns)" val={irRS(m.vendasAcoes)}
              nota={m.isento ? "até R$ 20 mil no mês: ganho em ações é isento" : "acima de R$ 20 mil no mês: sem isenção"} />
            <LinhaIR rot="Resultado das operações comuns" val={irRS(m.resAcoes + m.resOutros)} cor={irCor(m.resAcoes + m.resOutros)}
              nota={m.ganhoIsento > 0 ? `${irRS(m.ganhoIsento)} isento — vai para Rendimentos Isentos` : null} />
            {(m.prejComumAnt > 0 || m.compComum > 0) && (
              <LinhaIR rot="Prejuízo de meses anteriores" val={irRS(m.prejComumAnt)} nota={`compensado neste mês: ${irRS(m.compComum)}`} />
            )}
            <LinhaIR rot="Base de cálculo × 15%" val={`${irRS(m.baseComum)} → ${irRS(m.irComum)}`} />
            {temDT && <LinhaIR rot="Day trade: resultado · base × 20%" val={`${irRS(m.resDT)} · ${irRS(m.baseDT)} → ${irRS(m.irDT)}`} cor={irCor(m.resDT)} />}
            {temFII && <LinhaIR rot="FII: resultado · base × 20%" val={`${irRS(m.resFII)} · ${irRS(m.baseFII)} → ${irRS(m.irFII)}`} cor={irCor(m.resFII)} />}
          </div>
          <div>
            <LinhaIR rot="IR devido no mês" val={irRS(m.irDevido)} />
            <LinhaIR rot="IRRF abatido" val={irRS(m.irrfUsado)}
              nota={`${m.irrfInformado != null ? "informado das notas" : "estimado: 0,005% das vendas comuns"}${m.irrfSaldoFim > 0 ? ` · sobra ${irRS(m.irrfSaldoFim)} para os meses seguintes` : ""}`} />
            {m.acumAnt > 0 && <LinhaIR rot="Vindo de meses anteriores (abaixo de R$ 10)" val={irRS(m.acumAnt)} />}
            <LinhaIR rot="Imposto a pagar" val={irRS(m.valorDarf)} forte cor={m.darf ? T.amber : T.text}
              nota={!m.darf && m.acumFim > 0 ? "abaixo de R$ 10: passa para o mês seguinte" : null} />
            {prejFim > 0 && (
              <LinhaIR rot="Prejuízo que fica para compensar"
                val={irRS(prejFim)}
                nota={[m.prejComumFim > 0 && `comum ${irRS(m.prejComumFim)}`, m.prejDTFim > 0 && `day trade ${irRS(m.prejDTFim)}`,
                  m.prejFIIFim > 0 && `FII ${irRS(m.prejFIIFim)}`].filter(Boolean).join(" · ")} />
            )}
            {m.irrfSobraAno && (
              <LinhaIR rot={`IRRF de ${m.irrfSobraAno.ano} que sobrou`} val={irRS(m.irrfSobraAno.valor)}
                nota="não passa de ano: compense na declaração anual" />
            )}
          </div>
        </div>
      )}
      {m.vazio && (
        <div style={{ padding: "8px 14px 12px", fontSize: 12, color: T.faint }}>
          Sem vendas neste mês.
          {m.acumFim > 0 ? ` ${irRS(m.acumFim)} abaixo do mínimo seguem para o próximo DARF.` : ""}
          {prejFim > 0 ? ` Prejuízo a compensar: ${irRS(prejFim)}.` : ""}
        </div>
      )}
    </div>
  );
}

function ImpressaoIR({ rel }) {
  const mesesCom = rel.meses.filter((m) => !m.semHistorico);
  const th = { border: "1px solid #999", padding: "3px 5px", background: "#eee", textAlign: "left", fontWeight: 600 };
  const td = { border: "1px solid #bbb", padding: "3px 5px" };
  const tdn = { ...td, textAlign: "right", whiteSpace: "nowrap" };
  const linhas = [
    ["Vendas de ações — operações comuns", (m) => irRS(m.vendasAcoes)],
    ["Isenção de R$ 20 mil", (m) => (m.vazio ? "—" : m.isento ? "sim" : "não")],
    ["Resultado — operações comuns", (m) => irRS(m.resAcoes + m.resOutros)],
    ["Ganho isento", (m) => irRS(m.ganhoIsento)],
    ["Prejuízo comum anterior / compensado", (m) => `${irRS(m.prejComumAnt)} / ${irRS(m.compComum)}`],
    ["Base comum → IR 15%", (m) => `${irRS(m.baseComum)} → ${irRS(m.irComum)}`],
    ["Day trade: resultado → IR 20%", (m) => `${irRS(m.resDT)} → ${irRS(m.irDT)}`],
    ["FII: resultado → IR 20%", (m) => `${irRS(m.resFII)} → ${irRS(m.irFII)}`],
    ["IR devido", (m) => irRS(m.irDevido)],
    ["IRRF abatido", (m) => `${irRS(m.irrfUsado)}${m.irrfInformado != null ? " (notas)" : " (estimado)"}`],
    ["Vindo de meses anteriores (< R$ 10)", (m) => irRS(m.acumAnt)],
    ["Imposto a pagar", (m) => irRS(m.valorDarf)],
    ["Prejuízo a compensar no fim (comum / DT / FII)", (m) => `${irRS(m.prejComumFim)} / ${irRS(m.prejDTFim)} / ${irRS(m.prejFIIFim)}`],
    ["Custos usados", (m) => (m.vazio ? "—" : m.custosInformados != null ? `notas ${irRS(m.custosInformados)}` : `estimados ${irRS(m.custosEstimados)}`)],
  ];
  const tot = (k) => rel.opsPeriodo.reduce((a, x) => a + (x[k] || 0), 0);
  return (
    <div className="so-impressao" style={{ color: "#000", background: "#fff", fontFamily: "Arial, Helvetica, sans-serif", fontSize: "9.5pt", lineHeight: 1.35 }}>
      <div style={{ fontSize: "14pt", fontWeight: 700 }}>Relatório de operações para IR (DARF)</div>
      <div style={{ margin: "2px 0 8px" }}>
        Leilão Overnight · grupo <b>{rel.grupo?.nome}</b> · vendas de {fmtDate(rel.de)} a {fmtDate(rel.ate)} · gerado em{" "}
        {new Date(rel.geradoEm).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}
      </div>
      <div style={{ marginBottom: 8, color: "#333" }}>
        Preços do COTAHIST (B3): compra no fechamento do pregão da compra, venda na abertura do pregão seguinte. A
        operação conta no mês da venda. Custos: {mesesCom.some((m) => m.custosInformados != null) ? "total das notas quando informado; nos demais meses, " : ""}
        taxa de {numBR(rel.feePct || 0, 3)}% por operação (compra + venda).
      </div>

      <div style={{ fontWeight: 700, margin: "6px 0 3px" }}>DARF — código 6015</div>
      <table style={{ borderCollapse: "collapse", width: "100%", marginBottom: 8 }}>
        <thead><tr><th style={th}>Mês</th><th style={th}>Período de apuração</th><th style={th}>Vencimento</th><th style={th}>Valor</th><th style={th}>Situação</th></tr></thead>
        <tbody>
          {mesesCom.map((m) => (
            <tr key={m.ym}>
              <td style={td}>{irNomeMes(m.ym)}</td>
              <td style={td}>{fmtDate(fimDoMesTs(m.ym))}</td>
              <td style={td}>{m.darf ? fmtDate(m.darf.vencimento) : "—"}</td>
              <td style={tdn}>{m.darf ? irRS(m.darf.valor) : "—"}</td>
              <td style={td}>{m.darf ? "emitir DARF" : motivoSemDarf(m)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {mesesCom.length > 0 && (
        <table style={{ borderCollapse: "collapse", width: "100%", marginBottom: 8 }}>
          <thead><tr><th style={th}>Apuração</th>{mesesCom.map((m) => <th key={m.ym} style={{ ...th, textAlign: "right" }}>{irMesCurto(m.ym)}</th>)}</tr></thead>
          <tbody>
            {linhas.map(([rot, f]) => (
              <tr key={rot}><td style={td}>{rot}</td>{mesesCom.map((m) => <td key={m.ym} style={tdn}>{f(m)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      )}

      <div style={{ fontWeight: 700, margin: "6px 0 3px" }}>Operações vendidas no período ({rel.opsPeriodo.length})</div>
      <table style={{ borderCollapse: "collapse", width: "100%", fontSize: "8.5pt" }}>
        <thead><tr>
          {["Compra", "Venda", "Ativo", "Tipo", "Qtd", "Preço compra", "Valor compra", "Preço venda", "Valor venda", "Custos", "Resultado", "Obs."]
            .map((h) => <th key={h} style={th}>{h}</th>)}
        </tr></thead>
        <tbody>
          {rel.opsPeriodo.map((x) => (
            <tr key={x.id}>
              <td style={td}>{fmtDate(x.tsCompra)}</td>
              <td style={td}>{fmtDate(x.tsVenda)}</td>
              <td style={td}>{x.ativo}</td>
              <td style={td}>{TIPOS_FISCAIS[rel.tipoDe(x.ativo)]}</td>
              <td style={tdn}>{fmtBRL(x.qtd)}</td>
              <td style={tdn}>{numBR(x.pxCompra, 2)}</td>
              <td style={tdn}>{fmtBRL(x.valorCompra, 2)}</td>
              <td style={tdn}>{numBR(x.pxVenda, 2)}</td>
              <td style={tdn}>{fmtBRL(x.valorVenda, 2)}</td>
              <td style={tdn}>{fmtBRL(x.custo, 2)}</td>
              <td style={tdn}>{fmtBRL(x.resultado, 2)}</td>
              <td style={{ ...td, whiteSpace: "nowrap" }}>
                {[rel.dtNoDia.has(`${x.ativo}|${x.tsVenda}`) || rel.dtNoDia.has(`${x.ativo}|${x.tsCompra}`) ? "day trade" : null,
                  x.provisorio ? "provisório" : null, x.eventoSoc ? "evento?" : null].filter(Boolean).join(", ")}
              </td>
            </tr>
          ))}
          <tr>
            <td style={{ ...td, fontWeight: 700 }} colSpan={4}>Total</td>
            <td style={tdn}>{fmtBRL(tot("qtd"))}</td><td style={td} />
            <td style={tdn}>{fmtBRL(tot("valorCompra"), 2)}</td><td style={td} />
            <td style={tdn}>{fmtBRL(tot("valorVenda"), 2)}</td>
            <td style={tdn}>{fmtBRL(tot("custo"), 2)}</td>
            <td style={{ ...tdn, fontWeight: 700 }}>{fmtBRL(tot("resultado"), 2)}</td><td style={td} />
          </tr>
        </tbody>
      </table>
      {rel.vendeDepois.length > 0 && (
        <div style={{ marginTop: 6 }}>
          Comprado no período e vendido depois (entra no mês da venda):{" "}
          {rel.vendeDepois.map((x) => `${x.ativo} ${fmtDate(x.tsCompra)} (${fmtBRL(x.qtd)} ações)`).join("; ")}.
        </div>
      )}
      {rel.eventosPeriodo.some((e) => e.dt) && (
        <div style={{ marginTop: 6 }}>
          Day trade no período:{" "}
          {rel.eventosPeriodo.filter((e) => e.dt).map((e) => `${e.ativo} ${fmtDate(e.ts)} (${irRS(e.resultado)})`).join("; ")}.
        </div>
      )}
      <div style={{ fontWeight: 700, margin: "10px 0 3px" }}>Premissas</div>
      <ol style={{ margin: 0, paddingLeft: 16 }}>
        {IR_PREMISSAS.map((t) => <li key={t} style={{ marginBottom: 2 }}>{t.replace(/^\d+\.\s*/, "")}</li>)}
      </ol>
    </div>
  );
}

function RelatorioIR({ ds, itens, grupos, feePct, lotes, tiposIR, onTipo, ajustes, onAjuste, nOrganizar, pedido }) {
  const loteDe = useCallback((tk) => (lotes && lotes[tk] > 0 ? lotes[tk] : LOTE_PADRAO), [lotes]);
  const tipoDe = useCallback((tk) => (tiposIR && tiposIR[tk]) || tipoFiscalPadrao(tk).tipo, [tiposIR]);
  const [gid, setGid] = useState(null);
  const [de, setDe] = useState(null);
  const [ate, setAte] = useState(null);
  const [comoAberto, setComoAberto] = useState(false);
  const [ajAberto, setAjAberto] = useState(false);
  const [impN, setImpN] = useState(0);
  const [msg, setMsg] = useState(null);
  const secRef = useRef(null);

  const opsPorGrupo = useMemo(() => {
    const m = new Map();
    for (const g of grupos) m.set(g.id, operacoesIR(itens.filter((it) => it.grupoId === g.id), ds, feePct, loteDe));
    return m;
  }, [grupos, itens, ds, feePct, loteDe]);

  const nOpsDe = (g) => (opsPorGrupo.get(g.id) || []).length;
  const padrao = grupos.find((g) => g.tipo === "reais" && nOpsDe(g) > 0) || grupos.find((g) => nOpsDe(g) > 0) || grupos[0] || null;
  const grupo = grupos.find((g) => g.id === gid) || padrao;
  const ops = (grupo && opsPorGrupo.get(grupo.id)) || [];

  const mesesDoGrupo = useMemo(() => {
    const s = new Set();
    for (const o of ops) {
      if (o.status === "fechada" || o.status === "aberta") s.add(ymOf(o.tsVenda ?? o.tsCompra));
    }
    return Array.from(s).sort((a, b) => b - a);
  }, [ops]);
  const anosDoGrupo = Array.from(new Set(mesesDoGrupo.map((ym) => Math.floor(ym / 100)))).sort((a, b) => b - a);

  const ymPadrao = mesesDoGrupo[0] ?? ymOf(ds?.dates?.length ? ds.dates[ds.dates.length - 1] : Date.now());
  const deEf = de ?? inicioMesTs(ymPadrao);
  const ateEf = ate ?? fimDoMesTs(ymPadrao);

  useEffect(() => {
    if (!pedido) return;
    setGid(pedido.gid); setDe(null); setAte(null); setMsg(null);
    const t = setTimeout(() => {
      const el = secRef.current;
      if (el && el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 40);
    return () => clearTimeout(t);
  }, [pedido]);

  const rel = useMemo(() => {
    if (!grupo) return null;
    return relatorioIR({
      ops, grupo, ds, feePct, tipoDe,
      ajusteDoMes: (ym) => (ajustes && ajustes[`${grupo.id}|${ym}`]) || null,
      inicial: (ajustes && ajustes[`${grupo.id}|inicio`]) || null,
      de: deEf, ate: ateEf, nOrganizar, tiposInformados: tiposIR || {},
    });
  }, [ops, grupo, ds, feePct, tipoDe, ajustes, deEf, ateEf, nOrganizar, tiposIR]);

  /* imprimir: monta a versão clara fora do app e chama a impressão */
  useEffect(() => {
    if (!impN || typeof document === "undefined") return undefined;
    const body = document.body;
    body.classList.add("imprimindo-ir");
    const fim = () => body.classList.remove("imprimindo-ir");
    window.addEventListener("afterprint", fim, { once: true });
    const t = setTimeout(() => {
      try { window.print(); } catch (e) { fim(); setMsg("Este navegador não abriu a impressão."); }
    }, 80);
    return () => clearTimeout(t);
  }, [impN]);

  const baixarExcel = () => {
    if (!rel) return;
    try {
      XLSX.writeFile(montarPlanilhaIR(rel), nomeArquivoIR(rel) + ".xlsx");
      setMsg(`Planilha gerada: ${rel.opsPeriodo.length} ${rel.opsPeriodo.length === 1 ? "operação" : "operações"}, ${rel.meses.length} ${rel.meses.length === 1 ? "mês" : "meses"}.`);
    } catch (e) {
      setMsg("Falha ao gerar a planilha: " + (e?.message ?? "erro"));
    }
  };

  const escolherMes = (ym) => { setDe(inicioMesTs(ym)); setAte(fimDoMesTs(ym)); setMsg(null); };
  const escolherAno = (a) => { setDe(Date.UTC(a, 0, 1)); setAte(Date.UTC(a, 11, 31)); setMsg(null); };
  const mesAtivo = (ym) => deEf === inicioMesTs(ym) && ateEf === fimDoMesTs(ym);
  const anoAtivo = (a) => deEf === Date.UTC(a, 0, 1) && ateEf === Date.UTC(a, 11, 31);

  const cabTab = { padding: "7px 9px", textAlign: "right", borderBottom: `1px solid ${T.line}`, whiteSpace: "nowrap" };
  const celTab = { padding: "6px 9px", textAlign: "right", whiteSpace: "nowrap" };
  const selo = (x) => {
    const out = [];
    if (rel && (rel.dtNoDia.has(`${x.ativo}|${x.tsVenda}`) || rel.dtNoDia.has(`${x.ativo}|${x.tsCompra}`)))
      out.push(<span key="dt" style={{ color: T.amber }}>day trade</span>);
    if (x.eventoSoc) out.push(<span key="ev" style={{ color: T.down }}>evento?</span>);
    out.push(x.provisorio
      ? <span key="f" style={{ color: T.amber }}>⏳ provisório</span>
      : <span key="f" style={{ color: T.up }}>✓ COTAHIST</span>);
    return out.reduce((acc, el, i) => (i ? [...acc, <span key={"s" + i} style={{ color: T.faint }}> · </span>, el] : [el]), []);
  };
  const tot = (k) => (rel ? rel.opsPeriodo.reduce((a, x) => a + (x[k] || 0), 0) : 0);
  const mesesAjuste = rel ? rel.meses.filter((m) => !m.semHistorico && !m.vazio) : [];
  const inicial = (grupo && ajustes && ajustes[`${grupo.id}|inicio`]) || {};

  return (
    <section id="relatorio-ir" ref={secRef}
      style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, overflow: "hidden", scrollMarginTop: 12 }}>
      <div style={{ padding: "14px 18px", borderBottom: `1px solid ${T.line}`, display: "flex", flexWrap: "wrap",
        gap: 12, justifyContent: "space-between", alignItems: "flex-start" }}>
        <div style={{ maxWidth: 720 }}>
          <div style={{ fontWeight: 650, fontSize: 15 }}>Relatório de operações — IR e DARF</div>
          <div style={{ fontSize: 12.5, color: T.dim, lineHeight: 1.65, marginTop: 4 }}>
            As compras marcadas em ★ acompanhar, grupo por grupo, com o preço oficial do COTAHIST: compra no
            fechamento do pregão da compra, venda na abertura do pregão seguinte. Cada operação conta no mês
            da <b style={{ color: T.text }}>venda</b> — é o mês do DARF.
          </div>
        </div>
        <button onClick={() => setComoAberto((v) => !v)} aria-expanded={comoAberto}
          style={{ ...btnStyle, padding: "5px 11px", fontSize: 11.5, color: T.dim }}>
          {comoAberto ? "▾" : "▸"} como o app calcula
        </button>
      </div>

      {comoAberto && (
        <div style={{ padding: "12px 18px", borderBottom: `1px solid ${T.line}`, background: T.panelSoft }}>
          <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12.2, color: T.dim, lineHeight: 1.65 }}>
            {IR_PREMISSAS.map((t) => <li key={t} style={{ marginBottom: 4 }}>{t.replace(/^\d+\.\s*/, "")}</li>)}
          </ol>
        </div>
      )}

      <div style={{ padding: "12px 18px", display: "flex", flexWrap: "wrap", gap: 16, alignItems: "flex-end", borderBottom: `1px solid ${T.line}` }}>
        <Field label="Grupo">
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {grupos.map((g, i) => (
              <Chip key={g.id} active={grupo && g.id === grupo.id}
                onClick={() => { setGid(g.id); setDe(null); setAte(null); setMsg(null); }}>
                <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 8, background: corDoGrupo(g, i), marginRight: 6 }} />
                {g.nome} <span style={{ color: T.faint }}>{nOpsDe(g)}</span>
              </Chip>
            ))}
          </div>
        </Field>
        {mesesDoGrupo.length > 0 && (
          <Field label="Mês da venda">
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {mesesDoGrupo.map((ym) => (
                <Chip key={ym} active={mesAtivo(ym)} onClick={() => escolherMes(ym)}>{irMesCurto(ym)}</Chip>
              ))}
              {anosDoGrupo.map((a) => (
                <Chip key={"a" + a} active={anoAtivo(a)} onClick={() => escolherAno(a)}>{a} inteiro</Chip>
              ))}
            </div>
          </Field>
        )}
        {ds?.dates?.length > 0 && (
          <CamposPeriodo de={deEf} ate={ateEf} onDe={(ts) => { setDe(ts); setMsg(null); }} onAte={(ts) => { setAte(ts); setMsg(null); }} dates={ds.dates} />
        )}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginLeft: "auto" }}>
          <button onClick={baixarExcel} disabled={!rel}
            style={{ ...btnStyle, color: T.amber, borderColor: T.amber }}>⬇ Baixar Excel</button>
          <button onClick={() => { setMsg(null); setImpN((n) => n + 1); }} disabled={!rel}
            style={{ ...btnStyle, color: T.dim }}>🖨 Imprimir / PDF</button>
        </div>
      </div>

      {msg && <div style={{ padding: "8px 18px 0", fontFamily: T.mono, fontSize: 12, color: T.dim }}>{msg}</div>}

      {!rel || ops.length === 0 ? (
        <div style={{ padding: "16px 18px", fontSize: 12.5, color: T.faint }}>
          Nenhuma compra neste grupo ainda. As compras entram aqui quando você marca ★ acompanhar e coloca o papel no grupo.
        </div>
      ) : (
        <div style={{ padding: "12px 18px 16px", display: "grid", gap: 12, gridTemplateColumns: "minmax(0, 1fr)" }}>
          {rel.avisos.length > 0 && (
            <div style={{ display: "grid", gap: 5 }}>
              {rel.avisos.map((a) => (
                <div key={a.txt} style={{ fontSize: 12, lineHeight: 1.55, color: a.nivel === "alerta" ? T.text : T.dim,
                  borderLeft: `3px solid ${a.nivel === "alerta" ? T.amber : T.line}`, padding: "3px 0 3px 10px" }}>
                  {a.txt}
                </div>
              ))}
            </div>
          )}

          {rel.meses.map((m) => <CartaoMesIR key={m.ym} m={m} />)}

          <div>
            <div style={{ fontSize: 12.5, color: T.dim, margin: "4px 0 6px" }}>
              <b style={{ color: T.text }}>Operações vendidas de {fmtDate(rel.de)} a {fmtDate(rel.ate)}</b>
              <span style={{ fontFamily: T.mono, color: T.faint }}> · {rel.opsPeriodo.length}</span>
            </div>
            {rel.opsPeriodo.length === 0 ? (
              <div style={{ fontSize: 12, color: T.faint }}>Nenhuma venda neste período.</div>
            ) : (
              <div style={{ overflowX: "auto", border: `1px solid ${T.line}`, borderRadius: 8 }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: T.mono, fontSize: 11.8 }}>
                  <thead>
                    <tr style={{ color: T.faint, fontSize: 10, letterSpacing: 0.6 }}>
                      <th style={{ ...cabTab, textAlign: "left" }}>COMPRA</th>
                      <th style={{ ...cabTab, textAlign: "left" }}>VENDA</th>
                      <th style={{ ...cabTab, textAlign: "left" }}>ATIVO</th>
                      <th style={{ ...cabTab, textAlign: "left" }}>TIPO</th>
                      <th style={cabTab}>AÇÕES</th>
                      <th style={cabTab}>PREÇO COMPRA</th>
                      <th style={cabTab}>VALOR COMPRA</th>
                      <th style={cabTab}>PREÇO VENDA</th>
                      <th style={cabTab}>VALOR VENDA</th>
                      <th style={cabTab}>CUSTOS</th>
                      <th style={cabTab}>RESULTADO</th>
                      <th style={{ ...cabTab, textAlign: "left" }}>FONTE</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rel.opsPeriodo.map((x) => (
                      <tr key={x.id} className="rowhover" style={{ borderTop: `1px solid ${T.line}` }}>
                        <td style={{ ...celTab, textAlign: "left" }}>{fmtDate(x.tsCompra)}</td>
                        <td style={{ ...celTab, textAlign: "left" }}>{fmtDate(x.tsVenda)}</td>
                        <td style={{ ...celTab, textAlign: "left", color: T.text }}>{x.ativo}</td>
                        <td style={{ ...celTab, textAlign: "left", color: T.faint }}>{TIPOS_FISCAIS[rel.tipoDe(x.ativo)]}</td>
                        <td style={celTab}>{fmtBRL(x.qtd)}</td>
                        <td style={celTab}>{numBR(x.pxCompra, 2)}</td>
                        <td style={celTab}>{fmtBRL(x.valorCompra, 2)}</td>
                        <td style={celTab}>{numBR(x.pxVenda, 2)}</td>
                        <td style={celTab}>{fmtBRL(x.valorVenda, 2)}</td>
                        <td style={{ ...celTab, color: T.faint }}>{fmtBRL(x.custo, 2)}</td>
                        <td style={{ ...celTab, color: irCor(x.resultado) }}>{fmtBRL(x.resultado, 2)}</td>
                        <td style={{ ...celTab, textAlign: "left", fontSize: 10.5 }}>{selo(x)}</td>
                      </tr>
                    ))}
                    <tr style={{ borderTop: `1px solid ${T.line}`, background: T.panelSoft }}>
                      <td style={{ ...celTab, textAlign: "left", color: T.text }} colSpan={4}>Total</td>
                      <td style={celTab}>{fmtBRL(tot("qtd"))}</td>
                      <td style={celTab} />
                      <td style={celTab}>{fmtBRL(tot("valorCompra"), 2)}</td>
                      <td style={celTab} />
                      <td style={celTab}>{fmtBRL(tot("valorVenda"), 2)}</td>
                      <td style={{ ...celTab, color: T.faint }}>{fmtBRL(tot("custo"), 2)}</td>
                      <td style={{ ...celTab, color: irCor(tot("resultado")) }}>{fmtBRL(tot("resultado"), 2)}</td>
                      <td style={celTab} />
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
            {rel.vendeDepois.length > 0 && (
              <div style={{ fontSize: 11.5, color: T.faint, marginTop: 7, lineHeight: 1.6 }}>
                Comprado no período e vendido depois — entra no mês da venda:{" "}
                <span style={{ fontFamily: T.mono }}>
                  {rel.vendeDepois.map((x) => `${x.ativo} ${fmtDate(x.tsCompra)}`).join(" · ")}
                </span>
              </div>
            )}
          </div>

          <div style={{ borderTop: `1px solid ${T.line}`, paddingTop: 10 }}>
            <button onClick={() => setAjAberto((v) => !v)} aria-expanded={ajAberto}
              style={{ ...btnStyle, padding: "5px 11px", fontSize: 11.5, color: T.dim }}>
              {ajAberto ? "▾" : "▸"} ajustes para o DARF
            </button>
            {ajAberto && (
              <div style={{ marginTop: 10, display: "grid", gap: 14 }}>
                <div>
                  <div style={{ fontSize: 12, color: T.text, marginBottom: 4 }}>Valores das notas de corretagem</div>
                  <div style={{ fontSize: 11.5, color: T.faint, marginBottom: 8, lineHeight: 1.55 }}>
                    Em branco, o app usa a estimativa (a taxa de CONFIGURAÇÕES e 0,005% das vendas). Preenchido, vale o
                    número da nota: custos = corretagem + emolumentos + liquidação de todas as notas do mês.
                  </div>
                  {mesesAjuste.length === 0 && <div style={{ fontSize: 12, color: T.faint }}>Nenhum mês com operação no período.</div>}
                  {mesesAjuste.map((m) => {
                    const chave = `${grupo.id}|${m.ym}`;
                    const aj = (ajustes && ajustes[chave]) || {};
                    return (
                      <div key={m.ym} style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", padding: "4px 0" }}>
                        <span style={{ fontFamily: T.mono, fontSize: 12, color: T.dim, width: 118 }}>{irNomeMes(m.ym)}</span>
                        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: T.faint }}>
                          custos R$
                          <CampoValorIR valor={aj.custos ?? null} rotulo={`custos das notas em ${irNomeMes(m.ym)}`}
                            placeholder={`≈ ${fmtBRL(m.custosEstimados, 2)}`} onCommit={(v) => onAjuste(chave, { custos: v })} />
                        </label>
                        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: T.faint }}>
                          IRRF R$
                          <CampoValorIR valor={aj.irrf ?? null} rotulo={`IRRF das notas em ${irNomeMes(m.ym)}`}
                            placeholder={`≈ ${fmtBRL(m.irrfComumEst + m.irrfDTEst, 2)}`} onCommit={(v) => onAjuste(chave, { irrf: v })} />
                        </label>
                      </div>
                    );
                  })}
                </div>
                <div>
                  <div style={{ fontSize: 12, color: T.text, marginBottom: 4 }}>Prejuízo a compensar de antes do app</div>
                  <div style={{ fontSize: 11.5, color: T.faint, marginBottom: 8, lineHeight: 1.55 }}>
                    Saldo que você já tinha declarado antes da primeira operação deste grupo. Vale para o grupo
                    inteiro, desde a primeira venda.
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 14 }}>
                    {[["prejComum", "operações comuns"], ["prejDt", "day trade"], ["prejFii", "FII"]].map(([k, rot]) => (
                      <label key={k} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: T.faint }}>
                        {rot} R$
                        <CampoValorIR valor={inicial[k] ?? null} rotulo={`prejuízo anterior — ${rot}`} placeholder="0,00"
                          onCommit={(v) => onAjuste(`${grupo.id}|inicio`, { [k]: v })} />
                      </label>
                    ))}
                  </div>
                </div>
                {rel.tickers.length > 0 && (
                  <div>
                    <div style={{ fontSize: 12, color: T.text, marginBottom: 4 }}>Tipo de cada papel do período</div>
                    <div style={{ fontSize: 11.5, color: T.faint, marginBottom: 8, lineHeight: 1.55 }}>
                      Muda a alíquota e a isenção. O COTAHIST não separa unit de empresa e cota de fundo terminadas em 11;
                      o que o app presumiu aparece marcado.
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 18px" }}>
                      {rel.tickers.map((tk) => {
                        const pad = tipoFiscalPadrao(tk);
                        const informado = tiposIR && tiposIR[tk];
                        return (
                          <label key={tk} style={{ display: "flex", alignItems: "center", gap: 6, fontFamily: T.mono, fontSize: 12, color: T.dim }}>
                            {tk}
                            {/* presumido e não confirmado: a opção vazia deixa escolher até o
                                próprio tipo presumido (select não dispara onChange no valor atual) */}
                            <select value={informado || (pad.presumido ? "" : pad.tipo)}
                              onChange={(e) => onTipo(tk, !pad.presumido && e.target.value === pad.tipo ? null : e.target.value)}
                              style={{ ...inputStyle, padding: "4px 6px", fontSize: 12, minWidth: 0,
                                borderColor: pad.presumido && !informado ? T.amber : T.line }}>
                              {pad.presumido && !informado && (
                                <option value="" disabled>{TIPOS_FISCAIS[pad.tipo]} — presumido</option>
                              )}
                              {Object.entries(TIPOS_FISCAIS).map(([k, nome]) => <option key={k} value={k}>{nome}</option>)}
                            </select>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {impN > 0 && rel && typeof document !== "undefined" && createPortal(<ImpressaoIR rel={rel} />, document.body)}
    </section>
  );
}

/* =====================================================================
   v35 — PADRÕES DA ABA CONFIGURAÇÕES
   taxa        % por noite operada (compra + venda juntas)
   impacto     teto da ordem, em % do volume médio de 20 pregões
   precoMin    preço mínimo do papel (R$)
   topN        papéis por estratégia (votos de cada uma no MIX)
   queda       papéis do MIX quando mais de `limiar`% dos líquidos caíram
   normal      papéis do MIX nos outros dias (e tamanho da lista do Consenso)
   limiar      % dos papéis líquidos em queda que liga o termômetro
   janela      pregões do ranking do OPERAR e do motor de janela
   ===================================================================== */
export const CFG_PADRAO = {
  taxa: 0.046, impacto: 0.1, precoMin: 1, topN: 6,
  queda: TERMOMETRO_PADRAO.queda, normal: TERMOMETRO_PADRAO.normal, limiar: TERMOMETRO_PADRAO.limiar,
  janela: 10,
};
const LIMITES_CFG = {
  taxa: [0, 2], impacto: [0.01, 5], precoMin: [0, 100], topN: [1, 30],
  queda: [1, 20], normal: [1, 20], limiar: [30, 90], janela: [5, 600],
};
/* número fora da faixa ou texto quebrado volta para o padrão daquele campo */
export function normalizarCfg(v) {
  const out = { ...CFG_PADRAO };
  for (const [k, [lo, hi]] of Object.entries(LIMITES_CFG)) {
    const x = Number(v?.[k]);
    if (Number.isFinite(x)) out[k] = Math.min(hi, Math.max(lo, x));
  }
  for (const k of ["topN", "queda", "normal", "janela"]) out[k] = Math.round(out[k]);
  return out;
}

export default function App() {
  const storeRef = useRef(new Map()); // ticker -> Map ts -> registro
  const [dataRev, setDataRev] = useState(0); // incrementa a cada mudança na base
  const [booting, setBooting] = useState(true);
  const [parsing, setParsing] = useState(false);
  const [mergeMsg, setMergeMsg] = useState(null);
  const [saveWarn, setSaveWarn] = useState(null);
  const [baseMeta, setBaseMeta] = useState(null);     // metadados do COTAHIST publicado
  const [baseErro, setBaseErro] = useState(null);
  const [sincronizando, setSincronizando] = useState(false);
  const [aoVivo, setAoVivo] = useState(null);         // {estado, consultadoEm, n}
  const [buscandoVivo, setBuscandoVivo] = useState(false);
  /* v17 — 7 abas viraram 4. Em vez de reescrever as condições espalhadas pelo
     arquivo, o par (grupoTab, sub) deriva o mesmo `tab` de antes e `setTab`
     vira um adaptador. Toda a renderização existente segue valendo. */
  const [grupoTab, setGrupoTab] = useState("operar");
  const [subOperar, setSubOperar] = useState("executar");
  const [subEstr, setSubEstr] = useState("estrategias");

  const tab =
    grupoTab === "operar" ? subOperar :
    grupoTab === "estrategias" ? subEstr :
    grupoTab === "resultados" ? "acompanhar" :
    grupoTab === "config" ? "config" :
    grupoTab === "readme" ? "readme" : "base";

  const setTab = useCallback((id) => {
    if (id === "executar" || id === "hoje") { setGrupoTab("operar"); setSubOperar(id); }
    else if (id === "estrategias" || id === "comparar" || id === "mesames") { setGrupoTab("estrategias"); setSubEstr(id); }
    else if (id === "acompanhar" || id === "resultados") setGrupoTab("resultados");
    /* v29 — o MANUAL virou a aba READ ME, fora de ESTRATÉGIAS. Links antigos
       continuam funcionando: quem pedir "manual" cai no lugar novo. */
    else if (id === "readme" || id === "manual") setGrupoTab("readme");
    else if (id === "config") setGrupoTab("config");
    else setGrupoTab("base");
  }, []);

  /* =====================================================================
     v35 — CONFIGURAÇÕES: UM LUGAR SÓ PARA OS PARÂMETROS DO APP
     =====================================================================
     Taxa, impacto, preço mínimo, papéis por estratégia, termômetro do MIX e
     a janela do motor antigo saíram do cabeçalho e dos cantos das abas e
     moram na aba CONFIGURAÇÕES, gravados em "ovr3:config" (sincroniza entre
     aparelhos, campo a campo). O piso de liquidez continua em "ovr3:vol_min".
     Os nomes antigos (feePct, estTopN, mixMax...) viraram constantes lidas
     daqui, para o resto do app seguir funcionando igual.

     "Papéis por estratégia" agora vale também no COMPARAR (antes ele tinha
     um Top N próprio, 10): o MIX medido no gráfico é o mesmo que o OPERAR
     monta. E a "Janela (pregões)" virou uma só — ranking do OPERAR e as três
     do motor de janela (MÉDIA, APARADA, REVERSÃO v13). */
  const [cfg, setCfg] = useState(CFG_PADRAO);
  const mudarCfg = useCallback((patch) => {
    setCfg((prev) => {
      const next = { ...prev, ...patch };
      window.storage.set("ovr3:config", JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);
  const feePct = cfg.taxa;
  const lbDays = cfg.janela;
  const btLb = cfg.janela;
  const maxImpact = cfg.impacto;
  const estPrecoMin = cfg.precoMin;
  const estTopN = cfg.topN;
  const btTopN = cfg.topN;
  const termometro = useMemo(() => ({ queda: cfg.queda, normal: cfg.normal, limiar: cfg.limiar }),
    [cfg.queda, cfg.normal, cfg.limiar]);
  /* séries escondidas nas listas de comparação (COMPARAR e MÊS A MÊS). O
     júri do MIX continua usando todas — esconder é só não mostrar. */
  const [cfgAjuda, setCfgAjuda] = useState(null);   // qual explicação da aba CONFIGURAÇÕES está aberta
  const [ocultos, setOcultos] = useState(() => new Set());
  const alternarOculto = useCallback((id) => {
    setOcultos((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id); else n.add(id);
      window.storage.set("ovr3:ocultos", JSON.stringify(Array.from(n))).catch(() => {});
      return n;
    });
  }, []);
  /* v26 — PISO DE LIQUIDEZ: UM NÚMERO, NO CABEÇALHO, QUE FICA SALVO.
     Antes havia dois campos com o mesmo nome em lugares diferentes
     (RANKING E ALOCAÇÃO e COMPARAR), cada um com seu estado: dava para
     comparar estratégias a 10 MM e operar a 40 MM sem perceber. Agora é
     este estado, e ele é gravado — piso de segurança não pode voltar ao
     padrão só porque a página recarregou. */
  const [minVolMM, setMinVolMM] = useState(40);
  const aplicarMinVol = useCallback((v) => {
    const n = Math.max(0, +v || 0);
    setMinVolMM(n);
    window.storage.set("ovr3:vol_min", String(n)).catch(() => {});
  }, []);
  const [topN, setTopN] = useState(30);
  const [criterio, setCriterio] = useState("media");
  const [refTs, setRefTs] = useState(null);
  // ----- carteira compartilhada (Comparar + Mês a mês) -----
  const [carteira, setCarteira] = useState([]); // [{ativo, valor}]
  useEffect(() => {
    (async () => {
      try {
        const r = await window.storage.get("ovr3:carteira");
        if (r?.value) setCarteira(JSON.parse(r.value));
      } catch (e) { /* sem carteira salva */ }
    })();
  }, []);
  const saveCestaPadrao = (next) => {
    setCestaPadrao(next);
    window.storage.set("ovr3:cesta_padrao", JSON.stringify(next)).catch(() => {});
  };
  const saveCarteira = (next) => {
    setCarteira(next);
    window.storage.set("ovr3:carteira", JSON.stringify(next)).catch(() => {});
  };

  // ----- benchmarks customizados (nome + série diária de resultados) -----
  const [customBms, setCustomBms] = useState([]); // [{id, name, points}]
  const [bmMsg, setBmMsg] = useState(null);
  useEffect(() => {
    (async () => {
      try {
        const idx = await window.storage.get("ovr3:bmidx");
        if (!idx?.value) return;
        const list = JSON.parse(idx.value);
        const out = [];
        for (const it of list) {
          try {
            const r = await window.storage.get("ovr3:bm:" + it.id);
            if (r?.value) out.push({ id: it.id, name: it.name, points: JSON.parse(r.value) });
          } catch (e) { /* item ausente */ }
        }
        setCustomBms(out);
      } catch (e) { /* sem índice */ }
    })();
  }, []);
  const persistBmIndex = (list) =>
    window.storage.set("ovr3:bmidx", JSON.stringify(list.map(({ id, name }) => ({ id, name })))).catch(() => {});
  const addBenchmark = async (file, name) => {
    try {
      const { points, asPercent } = await parseBenchmarkFile(file);
      if (points.length < 5) { setBmMsg("Arquivo sem dados válidos (esperado: coluna de data + coluna de resultado diário)."); return; }
      const id = String(Date.now());
      const item = { id, name: (name || file.name.replace(/\.[^.]+$/, "")).slice(0, 30), points };
      const next = [...customBms, item];
      setCustomBms(next);
      persistBmIndex(next);
      window.storage.set("ovr3:bm:" + id, JSON.stringify(points)).catch(() => {});
      setBmMsg(`"${item.name}": ${points.length} pregões carregados (valores lidos como ${asPercent ? "porcentagem" : "fração decimal"}).`);
    } catch (e) { setBmMsg("Falha ao ler o arquivo do benchmark."); }
  };
  const renameBenchmark = (id, name) => {
    const next = customBms.map((b) => (b.id === id ? { ...b, name: name.slice(0, 30) } : b));
    setCustomBms(next); persistBmIndex(next);
  };
  const removeBenchmark = async (id) => {
    const next = customBms.filter((b) => b.id !== id);
    setCustomBms(next); persistBmIndex(next);
    try { await window.storage.delete("ovr3:bm:" + id); } catch (e) {}
    setCmpSelBms((prev) => { const n = new Set(prev); n.delete(id); return n; });
    setMmBench((prev) => (prev.type === "custom" && prev.id === id ? { type: "rf", annual: 12 } : prev));
  };

  const [perIni, setPerIni] = useState(null);
  const [perFim, setPerFim] = useState(null);
  const [cmpView, setCmpView] = useState("acum");     // 'acum' | 'diario'
  const [cmpSelBms, setCmpSelBms] = useState(() => new Set());
  const [mmMetric, setMmMetric] = useState("over");
  const [mmBench, setMmBench] = useState({ type: "rf", annual: 12 });
  /* v29 — QUADROS EXTRAS DO MÊS A MÊS.
     A matriz mensal só existia para a carteira manual. Agora cada quadro
     escolhe a própria fonte (a carteira ou qualquer estratégia do app) e
     dá para empilhar quantos você quiser. A coluna BENCH e o benchmark
     do cabeçalho da aba valem para TODOS os quadros de propósito: se
     cada um tivesse a própria régua, a comparação entre eles não
     significaria nada. */
  const [mmQuadros, setMmQuadros] = useState([]);
  const persistQuadros = useCallback((next) => {
    setMmQuadros(next);
    window.storage.set("ovr3:mm_quadros", JSON.stringify(next)).catch(() => {});
  }, []);

  const [showAll, setShowAll] = useState(false);
  const [verBacktest, setVerBacktest] = useState(false);   // PROPOSTA: painel de referência recolhido
  const [tickerSel, setTickerSel] = useState(null);
  const [viewSort, setViewSort] = useState(null);        // {key, dir:'desc'|'asc'} — só reordena a exibição
  const DEFAULT_COLS = ["mark","idx","ativo","media","aparada","maxDia","win","comp","maxDD","stockVar","volMed","cap","sugestao","acoes","curva"];
  /* ---- backtest de estratégias (aba Comparar) ---- */
  const [btIni, setBtIni] = useState(null);
  const [btFim, setBtFim] = useState(null);
  const [btRodando, setBtRodando] = useState(false);
  /* v31 — escopo do gráfico do COMPARAR, igual ao do RESULTADOS:
     'periodo'  = todas as noites entre De e Até
     'operadas' = só as noites em que você lançou cesta em algum grupo */
  const [btEscopo, setBtEscopo] = useState("periodo");
  const [btRes, setBtRes] = useState(null);
  const [btAtivoAberto, setBtAtivoAberto] = useState(null);
  const [btVisao, setBtVisao] = useState("acum");                 // 'acum' | 'diario'
  const [btSel, setBtSel] = useState(() => new Set(["cesta_padrao", "media", "reversao", "n_mix", "n_mix_nr", "n_mix_nr_fixo", "n_placar", "n_panico", "n_elastico"]));

  /* ----- v14: estratégias multi-indicador ----- */
  /* v14: a liquidez mínima é UMA só para o app inteiro. Antes a aba HOJE
     usava minVolMM e as abas novas um estVolMin separado — dois universos
     diferentes rodando ao mesmo tempo, e as listas nunca batiam. */
  /* v35 — preço mínimo e papéis por estratégia moram em CONFIGURAÇÕES (cfg) */
  const [estRes, setEstRes] = useState(null);          // backtest das 7 (base inteira)
  const [estRodando, setEstRodando] = useState(false);
  const [estAberta, setEstAberta] = useState(null);    // card expandido
  const [verCorrel, setVerCorrel] = useState(false);
  /* Quanto o operador decidiu pôr em cada papel. Vazio = sem conta nenhuma.
     v20 — a chave passou a ser `estrategia::ATIVO`, não só o ticker. Seguindo
     duas estratégias ao mesmo tempo, o mesmo papel pode aparecer nas duas e o
     valor de cada uma é uma decisão separada. */
  const [aportes, setAportes] = useState({});

  /* v20 — quais carteiras a aba OPERAR monta. Antes era só o MIX, fixo no
     código; não havia como seguir uma estratégia isolada nem combinar duas. */
  const [estrOperar, setEstrOperar] = useState(["mix"]);

  /* ============================================================
     v15: ABA ACOMPANHAMENTO
     - itens chegam automaticamente de EXECUTAR/ESTRATÉGIAS (marcados
       com a estrelinha) OU são lançados à mão no grupo "Entradas reais"
     - cada item nasce sem grupo ("a organizar") até você decidir
     - COTAHIST/backtest nunca é sobrescrito aqui: qtd/abertura/fechamento
       de hoje são sempre digitados por você, campo a campo
     ============================================================ */
  /* v17 — modelo novo. Cada item é uma compra: entra no fechamento do leilão
     de `dataEnvio` e sai na abertura do pregão seguinte.
     {id, ticker, estrategiaId, estrategiaNome, dataEnvio, grupoId,
      precoEntrada, origemPreco:'provisorio'|'cotahist', precoProvisorio,
      valorInvestido, abertura, origemAbertura:'manual'|'yahoo'|'cotahist'} */
  const [acompItens, setAcompItens] = useState([]);
  const [acompGrupos, setAcompGrupos] = useState([{ id: "reais", nome: "Entradas reais", tipo: "reais" }]);
  /* tamanho de lote por ticker: 100 para ações e units, 1 para FII, 10 para
     boa parte dos ETFs. O COTAHIST consolidado não traz essa classificação,
     então fica editável e é lembrado por ticker. */
  const [lotes, setLotes] = useState({});
  const [encadear, setEncadear] = useState(true);
  const [acompBuscando, setAcompBuscando] = useState(false);
  const [acompMsg, setAcompMsg] = useState(null);
  const [acompNovoGrupoNome, setAcompNovoGrupoNome] = useState("");
  const [acompRealTicker, setAcompRealTicker] = useState("");
  const [acompVisao, setAcompVisao] = useState("acum");   // 'acum' | 'diario'
  /* v25 — o que está aberto ou recolhido nos grupos do RESULTADOS.
     Guarda só o que você mexeu, como exceção à regra padrão; chave:
       g:<grupo>        o grupo inteiro
       m:<grupo>:<aaaamm>  um mês
       d:<grupo>:<ts>   uma cesta (um dia)
     Sem exceção gravada vale o padrão: mês e dia mais recentes abertos,
     o resto recolhido — e cesta com valor faltando sempre aberta. Assim a
     lista não cresce na tela com o tempo, e o que pede ação aparece. */
  const [acompAbertos, setAcompAbertos] = useState({});
  /* v18 — a cesta padrão virou lista EDITÁVEL de {ativo, valor}. Era uma
     constante em peso igual, o que impedia justamente o que o Thiago pediu:
     mexer nos ativos e no valor investido em cada um e ver a curva sair
     disso. Persistida, porque refazer a cesta a cada recarregamento é
     exatamente o tipo de atrito que faz a aba não ser usada. */
  const [cestaPadrao, setCestaPadrao] = useState(() => CESTA_PADRAO.map((a) => ({ ativo: a, valor: 10000 })));
  /* Escopo da curva do padrão em RESULTADOS:
     'periodo'  = intervalo inteiro, reconstruído do COTAHIST (novo padrão)
     'operadas' = só as noites em que você lançou algo (comparação pareada) */
  const [acompEscopo, setAcompEscopo] = useState("periodo");
  const [acompIni, setAcompIni] = useState(null);   // ts do pregão (v25: era aaaamm)
  const [acompFim, setAcompFim] = useState(null);   // ts do pregão
  /* v34 — relatório de IR: tipo fiscal confirmado por papel (ticker → acao |
     fii | etf | bdr), ajustes por grupo ("<grupo>|<aaaamm>" → {custos, irrf};
     "<grupo>|inicio" → prejuízo de antes do app) e o pedido de abrir o
     relatório num grupo, vindo do botão do cabeçalho do grupo. */
  const [tiposIR, setTiposIR] = useState({});
  const [irAjustes, setIrAjustes] = useState({});
  const [pedidoRelIR, setPedidoRelIR] = useState(null);

  useEffect(() => {
    (async () => {
      try {
        const r = await window.storage.get("ovr3:acomp_itens");
        if (r?.value) setAcompItens(migrarItensAcomp(JSON.parse(r.value)));
      } catch (e) { /* nada salvo ainda */ }
      try { const r = await window.storage.get("ovr3:acomp_grupos"); if (r?.value) setAcompGrupos(JSON.parse(r.value)); } catch (e) { /* nada salvo ainda */ }
      try { const r = await window.storage.get("ovr3:lotes"); if (r?.value) setLotes(JSON.parse(r.value)); } catch (e) { /* nada salvo ainda */ }
      try { const r = await window.storage.get("ovr3:tipos_ir"); if (r?.value) setTiposIR(JSON.parse(r.value) || {}); } catch (e) { /* nada confirmado ainda */ }
      try { const r = await window.storage.get("ovr3:ir_ajustes"); if (r?.value) setIrAjustes(JSON.parse(r.value) || {}); } catch (e) { /* sem ajuste */ }
      try { const r = await window.storage.get("ovr3:acomp_abertos"); if (r?.value) setAcompAbertos(JSON.parse(r.value) || {}); } catch (e) { /* tudo no padrão */ }
      try { const r = await window.storage.get("ovr3:encadear"); if (r?.value != null) setEncadear(r.value !== "0"); } catch (e) { /* padrão ligado */ }
      try {
        const r = await window.storage.get("ovr3:mm_quadros");
        /* a régua do MIX sem repetir mudou de id (mix_nr_v34 → mix_nr_fixo) */
        if (r?.value) { const v = JSON.parse(r.value); if (Array.isArray(v)) setMmQuadros(v.map((q) => (q && q.fonte === "mix_nr_v34" ? { ...q, fonte: "mix_nr_fixo" } : q))); }
      } catch (e) { /* nenhum quadro extra salvo */ }
      try { const r = await window.storage.get("ovr3:vol_min"); if (r?.value != null && +r.value >= 0) setMinVolMM(+r.value); } catch (e) { /* padrão 40 MM */ }
      try {
        const r = await window.storage.get("ovr3:config");
        const v = r?.value ? JSON.parse(r.value) : null;
        if (v && typeof v === "object") setCfg(normalizarCfg(v));
      } catch (e) { /* fica o padrão */ }
      try {
        const r = await window.storage.get("ovr3:ocultos");
        const v = r?.value ? JSON.parse(r.value) : null;
        if (Array.isArray(v)) setOcultos(new Set(v.map((x) => (x === "n_mix_nr_v34" ? "n_mix_nr_fixo" : x))));
      } catch (e) { /* nada escondido */ }
      try {
        const r = await window.storage.get("ovr3:cesta_padrao");
        const v = r?.value ? JSON.parse(r.value) : null;
        if (Array.isArray(v) && v.length) setCestaPadrao(v);
      } catch (e) { /* fica a cesta de fábrica */ }
      try {
        const r = await window.storage.get("ovr3:estr_operar");
        const v = r?.value ? JSON.parse(r.value) : null;
        if (Array.isArray(v) && v.length) setEstrOperar(v);
      } catch (e) { /* fica só o MIX */ }
    })();
  }, []);

  /* v20 — liga/desliga uma carteira na aba OPERAR. Nenhuma marcada deixaria
     a aba em branco, então a última não sai: volta para o MIX. */
  const alternarEstrOperar = useCallback((id) => {
    setEstrOperar((prev) => {
      const bruto = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      const next = bruto.length ? bruto : ["mix"];
      window.storage.set("ovr3:estr_operar", JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  /* v25 — grupo do RESULTADOS nasce marcado no gráfico do COMPARAR; se você
     desmarcar, fica desmarcado (o id é registrado como já visto). */
  const gruposVistos = useRef(new Set());
  useEffect(() => {
    const novos = acompGrupos.filter((g) => !gruposVistos.current.has(g.id));
    if (novos.length === 0) return;
    novos.forEach((g) => gruposVistos.current.add(g.id));
    setBtSel((prev) => { const n = new Set(prev); novos.forEach((g) => n.add("g_" + g.id)); return n; });
  }, [acompGrupos]);

  const persistAcompItens = useCallback((next) => {
    setAcompItens(next);
    window.storage.set("ovr3:acomp_itens", JSON.stringify(next)).catch(() => {});
  }, []);
  const persistAcompGrupos = useCallback((next) => {
    setAcompGrupos(next);
    window.storage.set("ovr3:acomp_grupos", JSON.stringify(next)).catch(() => {});
  }, []);

  /* chamado pela estrelinha em EXECUTAR e ESTRATÉGIAS — idempotente:
     mesmo ticker + estratégia + dia não duplica o envio. */
  /* O preço nasce SEMPRE marcado como provisório. Durante o pregão o que está
     escrito como "fechamento" é a cotação viva do Yahoo naquele segundo, não o
     preço do leilão — foi exatamente isso que fazia o item carregar um valor
     que minutos depois já não era o real. Quem promove para definitivo é o
     efeito de reconciliação abaixo, quando o COTAHIST daquela data chega. */
  /* v33 — o item já nasce com o valor e a quantidade calculados na aba
     OPERAR (padrão R$ 10.000, em lotes de 100). Sem valor informado (a ★ de
     ESTRATÉGIAS), entra com o padrão. */
  const enviarAcompanhamento = useCallback((ticker, estrategiaId, estrategiaNome, fechAnt, dataEnvio, valorIn, qtdIn) => {
    setAcompItens((prev) => {
      if (prev.some((it) => it.ticker === ticker && it.estrategiaId === estrategiaId && it.dataEnvio === dataEnvio)) return prev;
      const valor = valorIn === undefined ? APORTE_PADRAO : valorIn;
      const qtd = qtdIn === undefined ? acoesDoValor(valor, fechAnt) : qtdIn;
      const next = [...prev, {
        id: `${ticker}_${estrategiaId}_${dataEnvio}_${Date.now()}`,
        ticker, estrategiaId, estrategiaNome, dataEnvio,
        grupoId: null,
        precoEntrada: fechAnt, origemPreco: "provisorio", precoProvisorio: fechAnt,
        valorInvestido: valor > 0 ? valor : null, qtd: valor > 0 ? (qtd ?? 0) : null,
        abertura: null, origemAbertura: null,
      }];
      window.storage.set("ovr3:acomp_itens", JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  /* v25 — muda um ou vários nós da árvore do RESULTADOS de uma vez */
  const definirAbertos = useCallback((patch) => {
    setAcompAbertos((prev) => {
      const next = { ...prev, ...patch };
      window.storage.set("ovr3:acomp_abertos", JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  const persistLotes = useCallback((ticker, tam) => {
    setLotes((prev) => {
      const next = { ...prev, [ticker]: tam };
      window.storage.set("ovr3:lotes", JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  /* v34 — gravações do relatório de IR. Valor vazio apaga a chave, para a
     estimativa do app voltar a valer. */
  const definirTipoIR = useCallback((ticker, tipo) => {
    setTiposIR((prev) => {
      const next = { ...prev };
      if (tipo) next[ticker] = tipo; else delete next[ticker];
      window.storage.set("ovr3:tipos_ir", JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);
  const definirAjusteIR = useCallback((chave, patch) => {
    setIrAjustes((prev) => {
      const atual = { ...(prev[chave] || {}), ...patch };
      for (const k of Object.keys(atual)) if (atual[k] == null || !Number.isFinite(atual[k])) delete atual[k];
      const next = { ...prev };
      if (Object.keys(atual).length) next[chave] = atual; else delete next[chave];
      window.storage.set("ovr3:ir_ajustes", JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);
  const abrirRelatorioIR = useCallback((gid) => {
    setPedidoRelIR({ gid, n: Date.now() });
    setGrupoTab("resultados");
  }, []);

  const atualizarItemAcomp = useCallback((id, patch) => {
    setAcompItens((prev) => {
      const next = prev.map((it) => (it.id === id ? { ...it, ...patch } : it));
      window.storage.set("ovr3:acomp_itens", JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  const removerItemAcomp = useCallback((id) => {
    setAcompItens((prev) => {
      const next = prev.filter((it) => it.id !== id);
      window.storage.set("ovr3:acomp_itens", JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  const criarGrupoSimulacao = useCallback((nome) => {
    const nm = (nome || "").trim();
    if (!nm) return null;
    const id = "sim_" + Date.now();
    setAcompGrupos((prev) => {
      const next = [...prev, { id, nome: nm, tipo: "sim" }];
      window.storage.set("ovr3:acomp_grupos", JSON.stringify(next)).catch(() => {});
      return next;
    });
    return id;
  }, []);

  const removerGrupoSimulacao = useCallback((id) => {
    setAcompGrupos((prev) => {
      const next = prev.filter((g) => g.id !== id);
      window.storage.set("ovr3:acomp_grupos", JSON.stringify(next)).catch(() => {});
      return next;
    });
    setAcompItens((prev) => {
      const next = prev.map((it) => (it.grupoId === id ? { ...it, grupoId: null } : it));
      window.storage.set("ovr3:acomp_itens", JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  /* "Cotação de agora" nesta aba: só preenche ABERTURA de itens que ainda
     não têm valor manual — nunca sobrescreve o que você já digitou, e
     nunca toca no COTAHIST. Funciona a qualquer hora, dentro ou fora do
     horário de pregão. */
  const buscarAberturaAoVivoAcomp = useCallback(async () => {
    /* Regra combinada: o COTAHIST é definitivo e nunca é sobrescrito. Entre
       manual e Yahoo vale o último lançado, então aqui o Yahoo pode, sim,
       passar por cima de um valor digitado antes. */
    const alvo = acompItens.filter((it) => it.grupoId && it.origemAbertura !== "cotahist");
    if (alvo.length === 0) { setAcompMsg("Nenhum item pendente de abertura (organize os itens em um grupo primeiro)."); return; }
    setAcompBuscando(true);
    setAcompMsg(null);
    try {
      const tks = Array.from(new Set(alvo.map((it) => it.ticker)));
      const { incoming, ausentes } = await fetchCotacoesAoVivo(tks);
      setAcompItens((prev) => {
        const next = prev.map((it) => {
          if (!it.grupoId || it.origemAbertura === "cotahist") return it;
          const m = incoming.get(it.ticker);
          if (!m || m.size === 0) return it;
          const registro = Array.from(m.values())[0];
          return registro?.abertura > 0
            ? { ...it, abertura: registro.abertura, origemAbertura: "yahoo" }
            : it;
        });
        window.storage.set("ovr3:acomp_itens", JSON.stringify(next)).catch(() => {});
        return next;
      });
      setAcompMsg(
        `Cotação de agora: abertura buscada para ${tks.length} ativo(s)` +
        (ausentes?.length ? ` · ${ausentes.length} sem retorno` : "") + "."
      );
    } catch (e) {
      setAcompMsg(e.message || "falha ao buscar cotação de agora");
    } finally {
      setAcompBuscando(false);
    }
  }, [acompItens]);
  const [verHistorico, setVerHistorico] = useState(false);
  const [histDias, setHistDias] = useState(20);
  /* v35 — o antigo "Papéis no MIX" virou o termômetro (cfg.queda / cfg.normal) */

  /* v19 — MANUAL. Quando se chega aqui pelo "?" da legenda, a ficha
     correspondente abre destacada e a página rola até ela. */
  const [manualFoco, setManualFoco] = useState(null);
  /* v29 — seções do READ ME. Fechadas por padrão (menos a primeira), para a
     aba abrir como um índice e não como uma parede de texto. */
  const [readmeAberto, setReadmeAberto] = useState(() => ["visao"]);
  const dobrar = useCallback((id) => {
    setReadmeAberto((v) => (v.includes(id) ? v.filter((x) => x !== id) : [...v, id]));
  }, []);
  const abrirManual = useCallback((id) => {
    setManualFoco(id);
    setGrupoTab("readme");
    setReadmeAberto((v) => (v.includes("fichas") ? v : [...v, "fichas"]));
    setTimeout(() => {
      const el = typeof document !== "undefined" ? document.getElementById("guia-" + id) : null;
      if (el && el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
  }, []);

  const [colOrder, setColOrder] = useState(DEFAULT_COLS);
  const dragCol = useRef(null);
  useEffect(() => {
    (async () => {
      try {
        const r = await window.storage.get("ovr3:colOrder");
        if (r?.value) {
          const saved = JSON.parse(r.value).filter((c) => DEFAULT_COLS.includes(c));
          const missing = DEFAULT_COLS.filter((c) => !saved.includes(c));
          if (saved.length) setColOrder([...saved, ...missing]);
        }
      } catch (e) { /* sem ordem salva */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const moveCol = (fromId, toId) => {
    if (!fromId || fromId === toId) return;
    setColOrder((prev) => {
      const next = prev.filter((c) => c !== fromId);
      next.splice(next.indexOf(toId), 0, fromId);
      window.storage.set("ovr3:colOrder", JSON.stringify(next)).catch(() => {});
      return next;
    });
  };
  const headerSort = (key) => {
    setViewSort((prev) => prev && prev.key === key
      ? (prev.dir === "desc" ? { key, dir: "asc" } : null)
      : { key, dir: "desc" });
  };
  const [confirmClear, setConfirmClear] = useState(false);
  const [menuBase, setMenuBase] = useState(false);   // PROPOSTA: menu "⋯ mais" da barra da base
  const [marked, setMarked] = useState(() => new Set());
  const fileRef = useRef(null);

  /* marcados do dia: carregar/salvar */
  useEffect(() => {
    (async () => {
      try {
        const r = await window.storage.get("ovr3:marcados");
        if (r?.value) setMarked(new Set(JSON.parse(r.value)));
      } catch (e) { /* sem marcados salvos */ }
    })();
  }, []);
  const toggleMark = useCallback((ativo) => {
    setMarked((prev) => {
      const next = new Set(prev);
      if (next.has(ativo)) next.delete(ativo); else next.add(ativo);
      window.storage.set("ovr3:marcados", JSON.stringify(Array.from(next))).catch(() => {});
      return next;
    });
  }, []);

  /* ativos "excluídos da visualização" — só cosmético (risca e apaga a cor),
     nunca sai dos cálculos. Estado independente de `marked`: "desmarcar tudo"
     não mexe aqui, só o próprio botão desfaz. */
  /* acompanha a abertura do pregão só para o rótulo do botão não mentir
     quando a página fica aberta atravessando as 10h ou as 18h */
  const [mercadoAberto, setMercadoAberto] = useState(() => pregaoAberto());
  useEffect(() => {
    const id = setInterval(() => setMercadoAberto(pregaoAberto()), 30000);
    return () => clearInterval(id);
  }, []);

  const [excluidos, setExcluidos] = useState(() => new Set());
  useEffect(() => {
    (async () => {
      try {
        const r = await window.storage.get("ovr3:excluidos");
        if (r?.value) setExcluidos(new Set(JSON.parse(r.value)));
      } catch (e) { /* sem exclusões salvas */ }
    })();
  }, []);
  const toggleExcluido = useCallback((ativo) => {
    setExcluidos((prev) => {
      const next = new Set(prev);
      if (next.has(ativo)) next.delete(ativo); else next.add(ativo);
      window.storage.set("ovr3:excluidos", JSON.stringify(Array.from(next))).catch(() => {});
      return next;
    });
  }, []);
  /* Toda atualização de dados zera as exclusões: a leitura de "falso bom" valia
     para aquele retrato da base. Vale só para atualização pedida por você
     (sincronizar / cotação de agora) — recarregar a página preserva. */
  const limparExcluidos = useCallback(() => {
    setExcluidos(new Set());
    window.storage.set("ovr3:excluidos", "[]").catch(() => {});
  }, []);

  /* sincroniza com o COTAHIST publicado — sempre sobrescreve o histórico.
     `limparExclusoes` fica falso no carregamento inicial: abrir a página não é
     uma atualização pedida por você, então as exclusões sobrevivem ao reload. */
  const sincronizarBase = useCallback(async ({ limparExclusoes = true } = {}) => {
    setSincronizando(true); setBaseErro(null);
    try {
      const { incoming, meta } = await fetchBaseRemota();
      const { added, revised } = mergeIntoStore(storeRef.current, incoming);
      setBaseMeta(meta);
      if (limparExclusoes) limparExcluidos();
      setDataRev((r) => r + 1);
      setMergeMsg(`Base oficial sincronizada: ${fmtBRL(added)} pregões novos, ${fmtBRL(revised)} revisados.`);
      return true;
    } catch (e) {
      setBaseErro(e.message || "falha ao sincronizar a base");
      return false;
    } finally {
      setSincronizando(false);
    }
  }, [limparExcluidos]);

  /* carregar ao abrir: primeiro o que estiver salvo local, depois o oficial por cima */
  useEffect(() => {
    (async () => {
      storeRef.current = await loadStore();
      setDataRev((r) => r + 1);
      await sincronizarBase({ limparExclusoes: false });
      setBooting(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ds = useMemo(() => {
    if (storeRef.current.size === 0) return null;
    return computeDataset(storeRef.current, feePct);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataRev, feePct]);

  /* v28 — base que o motor das estratégias usa: a mesma, com as emendas de
     ticker aplicadas. BASE e RESULTADOS continuam lendo `ds` cru, que é
     onde o histórico por ticker original tem que aparecer. */
  const dsEstr = useMemo(() => (ds && encadear ? dsEncadeado(ds, feePct) : ds), [ds, encadear, feePct]);

  useEffect(() => {
    if (ds && (refTs == null || !ds.dates.includes(refTs))) {
      setRefTs(ds.dates[ds.dates.length - 1] ?? null);
    }
    if (ds && tickerSel == null) setTickerSel(Array.from(ds.byTicker.keys()).sort()[0] ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ds]);

  /* upload + merge */
  const handleFiles = useCallback((fileList) => {
    const files = Array.from(fileList || []).filter((f) => f && /\.(csv|txt)$/i.test(f.name));
    if (files.length === 0) return;
    setParsing(true); setMergeMsg(null); setSaveWarn(null);
    const readOne = (file) =>
      new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => {
          Papa.parse(reader.result, {
            delimiter: ";", skipEmptyLines: true,
            complete: (res) => resolve(res.data),
            error: () => resolve([]),
          });
        };
        reader.onerror = () => resolve([]);
        reader.readAsText(file, "ISO-8859-1");
      });
    Promise.all(files.map(readOne)).then(async (all) => {
      const { incoming } = parseRowsToIncoming(all.flat());
      const { added, revised, kept, changed } = mergeIntoStore(storeRef.current, incoming);
      setDataRev((r) => r + 1);
      setMergeMsg(
        `${files.length} arquivo(s): ${fmtBRL(added)} pregões novos, ${fmtBRL(revised)} revisados, ${fmtBRL(kept)} já existiam (mantidos). ` +
        `Atenção: o que o COTAHIST cobrir será sobrescrito na próxima sincronização.`
      );
      setParsing(false);
      // persistir só os grupos alterados
      const letters = new Set(Array.from(changed).map((t) => t[0]));
      const errs = await saveStore(storeRef.current, letters);
      if (errs.length) setSaveWarn(`Falha ao salvar grupos: ${errs.join(", ")} — os dados seguem na sessão, tente carregar de novo para regravar.`);
    });
  }, []);

  const autoBench = useMemo(() => (ds ? findBench(ds.byTicker) : null), [ds]);

  /* v25 — os períodos são dias (timestamp do pregão), não mais aaaamm.
     O backtest abre no mesmo recorte de antes: do dia 1 do mesmo mês do ano
     anterior até o último pregão da base. */
  const ultimoDaBase = ds && ds.dates.length ? ds.dates[ds.dates.length - 1] : null;
  useEffect(() => {
    if (!ds || ds.dates.length === 0 || btIni != null) return;
    const ult = ds.dates[ds.dates.length - 1];
    const d = new Date(ult);
    const alvo = Date.UTC(d.getUTCFullYear() - 1, d.getUTCMonth(), 1);
    setBtIni(ds.dates.find((t) => t >= alvo) ?? ds.dates[0]);
    setBtFim(ult);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ds, btIni]);

  /* v18 — período do RESULTADOS abre cobrindo a base inteira. A curva do
     padrão não depende mais de lançamento manual, então faz sentido mostrar
     tudo e deixar o usuário apertar o intervalo a partir daí. */
  useEffect(() => {
    if (!ds || ds.dates.length === 0) return;
    if (acompIni == null) setAcompIni(ds.dates[0]);
    if (acompFim == null) setAcompFim(ds.dates[ds.dates.length - 1]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ds]);

  /* v25 — "Até" colado no último pregão acompanha a base. Com mês isso era de
     graça (o mês corrente incluía o dia novo); com dia, sem isto, deixar o app
     aberto e sincronizar prenderia o Até no pregão de ontem. Só segue quem
     estava no fim: um Até escolhido no meio da série não se mexe. */
  const ultimoVisto = useRef(null);
  useEffect(() => {
    const ant = ultimoVisto.current;
    ultimoVisto.current = ultimoDaBase;
    if (ant == null || ultimoDaBase == null || ultimoDaBase === ant) return;
    setBtFim((v) => (v === ant ? ultimoDaBase : v));
    setAcompFim((v) => (v === ant ? ultimoDaBase : v));
    setPerFim((v) => (v === ant ? ultimoDaBase : v));
  }, [ultimoDaBase]);


  const benchObj = useMemo(() => (autoBench ? { mode: "rv", ticker: autoBench, label: autoBench } : null), [autoBench]);
  const benchLabel = benchObj?.label ?? "IBOV";
  const benchTickerRV = benchObj?.ticker ?? null;

  /* Indicadores técnicos de toda a base. Pesado, então só roda quando a
     base muda — não a cada troca de filtro. */
  const indPack = useMemo(() => {
    if (!dsEstr || dsEstr.dates.length < 150) return null;
    return computeIndicadores(dsEstr);
  }, [dsEstr]);

  /* v31 — assinatura dos PARÂMETROS da rodada. O De/Até não entra aqui de
     propósito: mudar o período não muda nenhuma noite, só quais noites são
     mostradas. O aviso de "rode de novo" agora só aparece quando muda algo
     que realmente altera o cálculo. */
  /* v31 — o que a aba SINAIS DO DIA mostra: a rodada da base inteira recortada
     pelo De/Até. Mexer no período não roda backtest nenhum. */
  const estResVista = useMemo(
    () => (estRes && ds ? recortarPacote(estRes, ds, btIni ?? -Infinity, btFim ?? Infinity) : estRes),
    [estRes, ds, btIni, btFim]);

  const assinaturaBt = useMemo(() => JSON.stringify({
    lb: btLb, topN: btTopN, minVolMM, termometro, precoMin: estPrecoMin,
    fee: feePct, encadear, bench: benchTickerRV,
    cesta: cestaPadrao, lotes, ultimo: ultimoDaBase,
  }), [btLb, btTopN, minVolMM, termometro, estPrecoMin, feePct, encadear,
       benchTickerRV, cestaPadrao, lotes, ultimoDaBase]);

  const rodarComparacao = useCallback(() => {
    if (!ds || ds.dates.length < 2) return;
    setBtRodando(true);
    setBtRes(null);
    // deixa o navegador pintar o "rodando…" antes de travar no cálculo
    setTimeout(() => {
      try {
        /* v25 — De e Até já são pregões: a noite entra quando a COMPRA cai
           entre os dois. `compraMax` é a última compra que a base consegue
           avaliar AGORA (precisa do pregão seguinte para vender). Fica
           congelada na rodada para os grupos do RESULTADOS, que são lidos ao
           vivo, não esticarem o eixo além do que as estratégias enxergaram. */
        /* v31 — A RODADA COBRE A BASE INTEIRA.
           Antes ela cobria o De/Até, e por isso mexer no período pedia um
           novo backtest. Como a escolha de cada noite só olha para trás, o
           resultado de uma noite é o mesmo em qualquer recorte: roda-se tudo
           uma vez e o De/Até vira filtro de exibição (recortarRes). */
        const tsIni = ds.dates[0];
        const tsFim = ds.dates[ds.dates.length - 1];
        const compraMax = Math.min(tsFim, ds.dates.length > 1 ? ds.dates[ds.dates.length - 2] : -Infinity);
        const comum = {
          tsIni, tsFim, lbDays: btLb, minVolMM, topN: btTopN,
          benchTicker: benchTickerRV,
        };
        const media = rodarBacktest(dsEstr, { ...comum, criterio: "media" });
        const aparada = rodarBacktest(dsEstr, { ...comum, criterio: "aparada" });
        const reversao = rodarBacktest(dsEstr, { ...comum, criterio: "reversao" });
        /* v14: as estratégias novas entram no mesmo comparador, com o mesmo
           período, liquidez e Top N — senão a comparação não vale nada. */
        let novas = {};
        if (indPack) {
          novas = backtestEstrategias(indPack, {
            minVolMM, precoMin: estPrecoMin, topN: btTopN,
            tsIni, tsFim, termometro, minNoites: 1,
          });
        }
        /* v18.1 — a cesta padrão é calculada AQUI, dentro da rodada.
           Na v18 ela era montada na renderização, lendo btIni/btFim ao vivo,
           enquanto as estratégias ficavam congeladas na última vez que o botão
           foi apertado. Bastava mexer no seletor de mês sem rodar de novo para
           as duas coisas passarem a falar de períodos diferentes no mesmo eixo
           — e como o eixo é a união das duas, aparecia trecho fora do intervalo
           pedido, com a cesta reta no zero antes de começar. Congelando junto,
           tudo no gráfico vem sempre da MESMA rodada. */
        const padrao = (() => {
          const bruta = serieCestaValores(ds, cestaPadrao, encadear, feePct,
            (tk) => lotes[tk] ?? LOTE_PADRAO);
          /* v25 — pela data da COMPRA, como as estratégias */
          const dentro = bruta
            .map((x) => ({ ...x, tsCompra: compraDaNoite(ds, x.ts) }))
            .filter((x) => x.tsCompra != null && x.tsCompra >= tsIni && x.tsCompra <= tsFim);
          if (dentro.length === 0) return null;
          return statsDaCurva(dentro);
        })();
        setBtRes({ media, aparada, reversao, novas, padrao, nCesta: cestaPadrao.filter((c) => c.valor > 0).length, params: { ...comum, compraMax, assin: assinaturaBt } });
      } catch (e) {
        setBtRes({ erro: e.message });
      } finally {
        setBtRodando(false);
      }
    }, 40);
  }, [ds, dsEstr, btLb, btTopN, minVolMM, benchTickerRV, assinaturaBt,
      indPack, estPrecoMin, termometro, cestaPadrao, encadear, feePct, lotes]);

  /* v29 — EXCEL DAS OPERAÇÕES. Uma aba por estratégia, linha por compra.
     Roda no mesmo período e com os mesmos parâmetros da aba COMPARAR: o
     arquivo tem que poder ser conferido contra o gráfico que está na tela. */
  const [xlsRodando, setXlsRodando] = useState(false);
  const [xlsMsg, setXlsMsg] = useState(null);
  const baixarOperacoes = useCallback(() => {
    if (!indPack || !dsEstr || btIni == null || btFim == null) return;
    setXlsRodando(true); setXlsMsg(null);
    setTimeout(() => {
      try {
        const blocos = operacoesDasEstrategias(indPack, {
          minVolMM, precoMin: estPrecoMin, topN: btTopN,
          tsIni: btIni, tsFim: btFim, termometro,
        });
        const comum = { tsIni: btIni, tsFim: btFim, lbDays: btLb, minVolMM, topN: btTopN, benchTicker: benchTickerRV };
        const daJanela = [
          ["media", "Escolha pela MEDIA"],
          ["aparada", "Escolha pela MEDIA APARADA"],
          ["reversao", "Queda Forte no Fundo"],
        ].map(([crit, nome]) =>
          operacoesDaJanela(dsEstr, rodarBacktest(dsEstr, { ...comum, criterio: crit }), nome, "j_" + crit)
        ).filter(Boolean);
        const todos = [...blocos, ...daJanela];
        if (todos.length === 0) { setXlsMsg("Nenhuma operação no período — amplie De/Até."); return; }
        const wb = montarPlanilhaOperacoes(todos, {
          periodo: `${fmtDate(btIni)} a ${fmtDate(btFim)}`,
          minVolMM: fmtBRL(minVolMM), precoMin: numBR(estPrecoMin, 2),
          topN: btTopN, mixMax: `${termometro.queda} em dia de queda (>${termometro.limiar}% dos líquidos), ${termometro.normal} nos demais`,
          feePct: numBR(feePct, 3), lbDays: btLb,
          geradoEm: new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }),
        });
        const iso = (ts) => new Date(ts).toISOString().slice(0, 10);
        XLSX.writeFile(wb, `operacoes-overnight_${iso(btIni)}_${iso(btFim)}.xlsx`);
        setXlsMsg(`${todos.length} estratégias · ${todos.reduce((a, b) => a + b.linhas.length, 0)} operações exportadas.`);
      } catch (e) {
        setXlsMsg("Falha ao gerar a planilha: " + (e?.message ?? "erro"));
      } finally {
        setXlsRodando(false);
      }
    }, 40);
  }, [indPack, dsEstr, btIni, btFim, btLb, btTopN, minVolMM, estPrecoMin, termometro, feePct, benchTickerRV]);

  // ----- derivados da carteira (dependem de ds) -----
  /* v25 — pregões em que a carteira tem dado (era a lista de meses). */
  const carteiraDates = useMemo(() => {
    if (!ds || carteira.length === 0) return [];
    const set = new Set();
    for (const c of carteira) {
      /* v18 — com encadeamento ligado, o período disponível de EMBJ3 tem que
         incluir os pregões de EMBR3. Sem isso o seletor trava em nov/2025 e
         o usuário não consegue nem PEDIR o intervalo completo. */
      const fontes = [c.ativo, ...(encadear ? (ENCADEAMENTO[c.ativo] || []) : [])];
      for (const t of fontes) {
        if (!ds.byTicker.has(t)) continue;
        for (const r of ds.byTicker.get(t)) set.add(r.ts);
      }
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [ds, carteira, encadear]);
  /* v29 — o período do MÊS A MÊS não pode mais depender de ter carteira: os
     quadros de estratégia existem sem carteira nenhuma. Sem carteira, o
     intervalo disponível é a base inteira. */
  const mmDates = useMemo(
    () => (carteiraDates.length > 0 ? carteiraDates : (ds?.dates ?? [])),
    [carteiraDates, ds]);
  useEffect(() => {
    if (mmDates.length > 0) {
      const a = mmDates[0], b = mmDates[mmDates.length - 1];
      if (perIni == null || perIni < a || perIni > b) setPerIni(a);
      if (perFim == null || perFim < a || perFim > b) setPerFim(b);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mmDates]);

  /* Benchmark resolvido uma vez: o chip "custom" guarda só o id, e as
     contas precisam dos pontos. */
  const mmSpec = useMemo(() => {
    if (mmBench.type !== "custom") return mmBench;
    const bm = customBms.find((b) => b.id === mmBench.id);
    return bm ? { type: "custom", id: bm.id, points: bm.points } : { type: "rf", annual: 12 };
  }, [mmBench, customBms]);

  const mesames = useMemo(() => {
    if (!ds || tab !== "mesames" || carteira.length === 0 || perIni == null || perFim == null) return null;
    const r = computeMesames(ds, carteira, mmSpec, benchTickerRV, perIni, perFim, encadear, feePct);
    if (r) r.metricKey = mmMetric;
    return r;
  }, [ds, tab, carteira, perIni, perFim, mmSpec, mmMetric, benchTickerRV, encadear, feePct]);

  /* v29 — curvas das estratégias no período da aba, calculadas uma vez e
     compartilhadas por todos os quadros. Só roda com a aba aberta e só se
     algum quadro pedir estratégia: é a conta mais cara do app. */
  const mmCurvas = useMemo(() => {
    if (!ds || tab !== "mesames" || perIni == null || perFim == null) return null;
    if (!mmQuadros.some((q) => q.fonte && q.fonte !== "carteira")) return null;
    const out = {};
    const pedidas = new Set(mmQuadros.map((q) => q.fonte));
    if (indPack && Array.from(pedidas).some((f) => !MM_JANELA[f] && f !== "carteira")) {
      const bt = backtestEstrategias(indPack, {
        minVolMM, precoMin: estPrecoMin, topN: btTopN,
        tsIni: perIni, tsFim: perFim, termometro, minNoites: 1,
      });
      for (const [id, r] of Object.entries(bt))
        if (r && !r.erro && Array.isArray(r.curva)) out[id] = r.curva;
    }
    for (const f of pedidas) {
      const crit = MM_JANELA[f];
      if (!crit) continue;
      const r = rodarBacktest(dsEstr, {
        tsIni: perIni, tsFim: perFim, lbDays: btLb, minVolMM,
        topN: btTopN, criterio: crit, benchTicker: benchTickerRV,
      });
      if (r && !r.erro) out[f] = r.curva;
    }
    return out;
  }, [ds, dsEstr, indPack, tab, perIni, perFim, mmQuadros, minVolMM, estPrecoMin,
      btTopN, btLb, termometro, benchTickerRV]);

  const mmExtras = useMemo(() => {
    if (!ds || tab !== "mesames") return [];
    return mmQuadros.map((q) => {
      if (q.fonte === "carteira") {
        const r = carteira.length && perIni != null && perFim != null
          ? computeMesames(ds, carteira, mmSpec, benchTickerRV, perIni, perFim, encadear, feePct) : null;
        return { ...q, nome: MM_FONTES.carteira, res: r };
      }
      const curva = mmCurvas?.[q.fonte] ?? null;
      return { ...q, nome: MM_FONTES[q.fonte] ?? q.fonte, res: curva ? mesamesDeCurva(ds, curva, mmSpec, benchTickerRV) : null };
    });
  }, [ds, tab, mmQuadros, mmCurvas, mmSpec, benchTickerRV, carteira, perIni, perFim, encadear, feePct]);


  /* v26 — liquidez de 20 pregões de cada ticker na data de referência, e
     quantos passam no piso. Uma conta só, usada no cabeçalho, na cesta
     padrão e nos lançamentos manuais — assim o número que o cabeçalho
     mostra é o mesmo que marca os papéis nas listas. */
  const liqRef = useMemo(() => {
    const m = new Map();
    if (!ds || refTs == null) return m;
    for (const tk of ds.byTicker.keys()) m.set(tk, liquidezMedia(ds, tk, refTs));
    return m;
  }, [ds, refTs]);

  const elegiveis = useMemo(() => {
    const piso = minVolMM * 1e6;
    let n = 0;
    for (const v of liqRef.values()) if (v != null && v >= piso) n++;
    return { n, ts: refTs, piso };
  }, [liqRef, minVolMM, refTs]);

  /* Papel abaixo do piso na data de referência. Vale para a cesta padrão,
     que é escolha manual: não bloqueia, marca. */
  const abaixoDoPiso = useCallback((tk) => {
    const v = liqRef.get(tk);
    return v == null || v < minVolMM * 1e6;
  }, [liqRef, minVolMM]);

  const rank = useMemo(() => {
    if (!dsEstr || refTs == null) return null;
    return computeRanking(dsEstr, refTs, lbDays, minVolMM, topN, criterio, benchObj);
  }, [dsEstr, refTs, lbDays, minVolMM, topN, criterio, benchObj]);

  const signals = useMemo(() => {
    if (!dsEstr || refTs == null) return [];
    return computeSignals(dsEstr, refTs, minVolMM, benchTickerRV);
  }, [dsEstr, refTs, minVolMM, benchTickerRV]);

  /* v32 — MIX sem repetir na aba OPERAR: fica de fora o que você marcou em
     "acompanhar" no pregão ANTERIOR ao da compra, em qualquer estratégia —
     é a sua entrada real. Chave em texto para o cálculo das carteiras não
     refazer a cada estrelinha clicada hoje. */
  const acompOntemChave = useMemo(() => {
    if (!indPack || refTs == null) return "";
    const iRef = indPack.dates.indexOf(refTs);
    const ontemTs = iRef > 0 ? indPack.dates[iRef - 1] : null;
    if (ontemTs == null) return "";
    return Array.from(new Set(acompItens.filter((it) => it.dataEnvio === ontemTs).map((it) => it.ticker)))
      .sort().join(",");
  }, [indPack, refTs, acompItens]);

  /* O que cada estratégia recomenda para a data selecionada. */
  const recs = useMemo(() => {
    if (!indPack || refTs == null) return null;
    return recomendacoesDoDia(indPack, refTs, {
      minVolMM: minVolMM, precoMin: estPrecoMin, topN: estTopN,
      termometro,
      excluirOntem: acompOntemChave ? acompOntemChave.split(",") : [],
      origemExclusao: "acompanhar",
    });
  }, [indPack, refTs, minVolMM, estPrecoMin, estTopN, termometro, acompOntemChave]);

  /* v20 — as carteiras marcadas, sempre na ordem canônica (e não na ordem em
     que foram clicadas, que embaralharia os blocos a cada clique). */
  const carteirasSel = useMemo(() => {
    if (!recs || recs.erro) return [];
    return CARTEIRAS_OPERAR
      .filter((id) => estrOperar.includes(id))
      .map((id) => recs.carteiras[id])
      .filter(Boolean);
  }, [recs, estrOperar]);

  /* Alocação da noite: cada papel do Top N entra com o próprio teto de
     impacto (% do volume médio), sem alvo de capital. O total é apenas a
     soma do que a lista comporta. */
  const sizing = useMemo(() => {
    if (!rank || rank.rows.length === 0) return null;
    const alloc = new Map();
    let total = 0;
    for (const r of rank.rows.slice(0, topN)) {
      const cap = (r.volMed * maxImpact) / 100;
      const vRound = Math.floor(cap / 100) * 100;
      if (vRound <= 0) continue;
      total += vRound;
      alloc.set(r.ativo, { valor: vRound, cap });
    }
    return { alloc, total, nUsados: alloc.size };
  }, [rank, topN, maxImpact]);

  /* Placar dos últimos pregões. Só calcula quando o painel está aberto —
     refaz a carteira de N dias e é caro. */
  const histCarteiras = useMemo(() => {
    if (!indPack || !verHistorico) return null;
    return historicoCarteiras(indPack, {
      minVolMM: minVolMM, precoMin: estPrecoMin, topN: estTopN,
      termometro,
    }, histDias, estrOperar);
  }, [indPack, verHistorico, histDias, minVolMM, estPrecoMin, estTopN, termometro, estrOperar]);

  const refDate = refTs != null ? new Date(refTs) : null;
  const refDow = refDate ? refDate.getUTCDay() : null;

  /* v17 — a base alcançou o último pregão fechado? */
  const pregaoEsperado = useMemo(() => ultimoPregaoEsperado(new Date()), [dataRev]);
  const ultimoPregaoBase = useMemo(() => {
    if (baseMeta?.ultimoPregao) {
      const [y, m, d] = baseMeta.ultimoPregao.split("-").map(Number);
      return Date.UTC(y, m - 1, d);
    }
    return ds && ds.dates.length ? ds.dates[ds.dates.length - 1] : null;
  }, [baseMeta, ds]);
  const faltamPregoes = useMemo(() => {
    if (!ds || ultimoPregaoBase == null) return 0;
    /* conta dias úteis (fora feriado) entre o que a base tem e o esperado */
    let n = 0, cur = pregaoEsperado;
    while (cur > ultimoPregaoBase && n < 30) {
      const dt = new Date(cur), dow = dt.getUTCDay();
      if (dow !== 0 && dow !== 6 && !FERIADOS_B3.has(dt.toISOString().slice(0, 10))) n++;
      cur -= 86400000;
    }
    return n;
  }, [ds, ultimoPregaoBase, pregaoEsperado]);
  const baseAtrasada = faltamPregoes > 0;

  /* Um preço só é definitivo depois que o COTAHIST daquele pregão saiu. Antes
     disso o que está na base é a cotação viva do Yahoo, que ainda vai mudar no
     leilão de fechamento. */
  const precoAindaProvisorio = useCallback(
    (ts) => ts != null && ultimoPregaoBase != null && ts > ultimoPregaoBase,
    [ultimoPregaoBase]
  );

  /* ============================================================
     v17 — RECONCILIAÇÃO COM O COTAHIST
     Roda toda vez que a base muda. Duas correções:
       1) preço de ENTRADA provisório vira o fechamento oficial da data;
       2) ABERTURA é preenchida com a oficial do pregão seguinte.
     O COTAHIST manda sempre — inclusive por cima do que foi digitado ou
     puxado do Yahoo, que é a precedência combinada. O valor anterior fica
     guardado em `precoProvisorio` só para a tela poder mostrar o ajuste.
     ============================================================ */
  useEffect(() => {
    if (!ds || ultimoPregaoBase == null) return;
    setAcompItens((prev) => {
      let mudou = false;
      const next = prev.map((it) => {
        const arr = ds.byTicker.get(it.ticker);
        if (!arr) return it;
        let novo = it;

        if (it.origemPreco !== "cotahist" && it.dataEnvio <= ultimoPregaoBase) {
          const barra = arr.find((r) => r.ts === it.dataEnvio);
          if (barra && barra.fech > 0) {
            novo = { ...novo, precoEntrada: barra.fech, origemPreco: "cotahist" };
            mudou = true;
          }
        }

        /* a venda é na abertura do pregão SEGUINTE ao da entrada */
        const iSaida = ds.dates.findIndex((t) => t > it.dataEnvio);
        const tsSaida = iSaida >= 0 ? ds.dates[iSaida] : null;
        if (tsSaida != null && novo.origemAbertura !== "cotahist" && tsSaida <= ultimoPregaoBase) {
          const barra = arr.find((r) => r.ts === tsSaida);
          if (barra && barra.abertura > 0) {
            novo = { ...novo, abertura: barra.abertura, origemAbertura: "cotahist" };
            mudou = true;
          }
        }
        return novo;
      });
      if (!mudou) return prev;
      window.storage.set("ovr3:acomp_itens", JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, [ds, ultimoPregaoBase]);


  const staleTickers = useMemo(() => {
    if (!ds || refTs == null) return 0;
    let stale = 0;
    for (const [, arr] of ds.byTicker) if (arr[arr.length - 1].ts < refTs) stale++;
    return stale;
  }, [ds, refTs]);

  const dowGuide = (() => {
    if (refDow == null) return null;
    switch (refDow) {
      case 1: return { warn: false, text: "Montagem de segunda → venda terça na abertura. Overnight normal." };
      case 2: return { warn: false, text: "Montagem de terça → venda quarta na abertura. Historicamente uma das boas montagens." };
      case 3: return { warn: false, text: "Montagem de quarta → venda quinta na abertura. Se houver sinais de reversão, priorize-os." };
      case 4: return lbDays <= 21
        ? { warn: false, text: "Quinta com janela curta e re-ranqueamento frequente: no backtest fora da amostra a montagem ficou ~neutra (-0,02%). Pode operar normalmente — mas é o dia mais fraco da semana junto com quarta." }
        : { warn: true, text: "QUINTA com janela longa: o gap quinta→sexta foi negativo no backtest (-0,13% na carteira de 12 meses). Sugestão validada: monte normalmente, mas não venda na abertura de sexta — segure e venda na abertura de segunda. Com janela curta re-ranqueada diariamente, esse ajuste não é necessário." };
      case 5: return { warn: false, text: "Montagem de sexta → venda segunda na abertura. Melhor overnight da semana no backtest (+0,26% na carteira, fora da amostra)." };
      default: return { warn: false, text: "Data de referência cai em fim de semana — verifique os dados." };
    }
  })();

  const tickers = useMemo(
    () => (ds ? Array.from(ds.byTicker.keys()).sort() : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ds]
  );
  const tickerRows = useMemo(() => {
    if (!ds || !tickerSel || !ds.byTicker.has(tickerSel)) return [];
    return ds.byTicker.get(tickerSel).slice().reverse(); // mais novo em cima
  }, [ds, tickerSel]);

  const totalRows = useMemo(() => {
    let n = 0;
    for (const [, m] of storeRef.current) n += m.size;
    return n;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataRev]);

  const handleClear = async () => {
    if (!confirmClear) { setConfirmClear(true); setTimeout(() => setConfirmClear(false), 4000); return; }
    await clearStore();
    storeRef.current = new Map();
    setDataRev((r) => r + 1);
    setRefTs(null); setTickerSel(null); setMergeMsg(null); setConfirmClear(false);
  };

  /* Retrato do pregão em andamento — o "clique" que substitui o download manual.
     O que entrar aqui é provisório: o COTAHIST sobrescreve à noite. */
  const buscarAoVivo = useCallback(async () => {
    const lista = Array.from(storeRef.current.keys());
    if (lista.length === 0) return;

    /* Fora do pregão não há intraday para buscar: o botão passa a fazer o que
       realmente atualiza a base nesse horário, que é puxar o COTAHIST. */
    if (!pregaoAberto()) {
      limparExcluidos();
      await sincronizarBase();
      setMergeMsg((m) =>
        (m ? m + " " : "") +
        "Fora do pregão (dias úteis, 10h–18h): buscamos só o COTAHIST da B3, sem intraday."
      );
      return;
    }

    setBuscandoVivo(true); setBaseErro(null);
    try {
      const { incoming, estado, consultadoEm, ausentes, falhas } = await fetchCotacoesAoVivo(lista);
      /* TRAVA: a cotação ao vivo só pode escrever no pregão de hoje. Papel que
         não negociou ainda volta do Yahoo com o carimbo do pregão anterior —
         sem essa trava ele sobrescreveria o COTAHIST já conferido. */
      const hojeTs = tsPregao(new Date());
      const { added, revised, recusados, recusadosPor } =
        mergeIntoStore(storeRef.current, incoming, { somenteTs: hojeTs });
      limparExcluidos();
      setDataRev((r) => r + 1);
      /* O pregão de hoje passou a existir na base. Se a data de referência
         ainda apontava para o último pregão fechado, ela avança sozinha —
         senão o painel continua mostrando a operação de ontem, que já
         acabou, e as sugestões de hoje ficam invisíveis. */
      if (storeRef.current && hojeTs != null) {
        let existeHoje = false;
        for (const m of storeRef.current.values()) if (m.has(hojeTs)) { existeHoje = true; break; }
        if (existeHoje) setRefTs(hojeTs);
      }
      setAoVivo({ estado, consultadoEm, n: incoming.size, recusados });
      setMergeMsg(
        `Cotação ao vivo: ${incoming.size} ativos (${fmtBRL(added)} pregões novos, ${fmtBRL(revised)} atualizados)` +
        (ausentes.length ? ` · ${ausentes.length} sem retorno` : "") +
        (recusados > 0
          ? ` · ${recusados} recusados por virem com data antiga (${Array.from(recusadosPor.keys()).slice(0, 4).join(", ")}${recusadosPor.size > 4 ? "…" : ""}) — histórico preservado`
          : "") +
        `. Valores provisórios até o COTAHIST da noite.`
      );
      /* Antes o motivo da falha vinha do servidor e era descartado aqui, então
         "sem retorno" aparecia sem explicação. Agora aparece. */
      if (incoming.size === 0 && falhas?.length) {
        setBaseErro(`Cotação não retornou nada. Motivo do servidor: ${falhas[0]}`);
      }
    } catch (e) {
      setBaseErro(e.message || "falha ao buscar cotação ao vivo");
    } finally {
      setBuscandoVivo(false);
    }
  }, [sincronizarBase, limparExcluidos]);

  const tabBtn = (id, label) => (
    <button onClick={() => setGrupoTab(id)} style={{
      padding: "8px 16px", cursor: "pointer", background: "transparent", whiteSpace: "nowrap", flexShrink: 0,
      border: "none", borderBottom: `2px solid ${grupoTab === id ? T.amber : "transparent"}`,
      color: grupoTab === id ? T.text : T.faint, fontFamily: T.mono, fontSize: 13, letterSpacing: 0.5,
    }}>{label}</button>
  );

  /* sub-abas dentro de OPERAR e ESTRATÉGIAS */
  const subBtn = (id, label, atual, set) => (
    <button onClick={() => set(id)} style={{
      padding: "5px 13px", cursor: "pointer", borderRadius: 20,
      background: atual === id ? T.amberSoft : "transparent",
      border: `1px solid ${atual === id ? T.amber : T.line}`,
      color: atual === id ? T.amber : T.faint,
      fontFamily: T.mono, fontSize: 11.5, letterSpacing: 0.4,
    }}>{label}</button>
  );

  return (
    <div style={{ minHeight: "100vh", background: T.bg, color: T.text, fontFamily: T.sans }}>
      <style>{`
        input[type=number]::-webkit-inner-spin-button{opacity:.4}
        select option{background:${T.panel}}
        tr.rowhover:hover td:not([data-fixa]){background:${T.panelSoft}}
        @media (prefers-reduced-motion: reduce){*{transition:none!important}}
        button:focus-visible, input:focus-visible, select:focus-visible{outline:2px solid ${T.amber}; outline-offset:1px}

        /* impressão / PDF do relatório de IR: a versão clara mora fora do
           #root e só aparece quando o relatório pede a impressão */
        .so-impressao{display:none}
        @media print{
          body.imprimindo-ir{background:#fff!important}
          body.imprimindo-ir #root{display:none!important}
          body.imprimindo-ir .so-impressao{display:block!important}
          @page{margin:12mm}
        }

        /* barra de botões da cesta: grade de 12 colunas */
        .bbar{display:grid;grid-template-columns:repeat(12,1fr);gap:12px 22px;align-items:end}
        .bstats{grid-column:span 8;display:flex;flex-wrap:wrap;gap:10px 26px;align-items:flex-end}
        .bacts{grid-column:span 4;display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;align-items:flex-end}
        @media (max-width:1350px){
          .bbar{grid-template-columns:repeat(6,1fr)}
          .bstats{grid-column:span 6}
          .bacts{grid-column:span 6;justify-content:flex-start}
        }
        @media (max-width:720px){
          .bbar{grid-template-columns:1fr}
          .bstats,.bacts{grid-column:span 1}
        }
      `}</style>

      <header style={{
        display: "flex", flexWrap: "wrap", gap: 14, alignItems: "center", justifyContent: "space-between",
        padding: "18px 26px 0", borderBottom: `1px solid ${T.line}`,
      }}>
        <div>
          <div style={{ fontFamily: T.mono, fontSize: 11, letterSpacing: 2.5, color: T.amber }}>B3 · ESTRATÉGIA OVERNIGHT</div>
          <h1 style={{ margin: "2px 0 0", fontSize: 22, fontWeight: 650, letterSpacing: -0.3 }}>
            Leilão Overnight{" "}
            {/* v36 — sem número de versão na tela: o carimbo diz só quando o app
                foi publicado, que é o que serve para conferir se a atualização
                entrou no ar. */}
            <span style={{ fontSize: 12, color: T.faint, fontFamily: T.mono }}
              title="Data e hora em que este app foi publicado">
              atualizado em {String(__BUILD__).replace(/^(\d{4})-(\d{2})-(\d{2})/, "$3/$2/$1")}
            </span>{" "}
            <NuvemStatus />
          </h1>
        </div>
        <AuctionClock />
        {/* v35 — aba CONFIGURAÇÕES. A linha rola de lado em tela estreita em vez
            de empurrar a última aba para fora. */}
        <div style={{ width: "100%", display: "flex", gap: 4, overflowX: "auto" }}>
          {tabBtn("operar", "OPERAR")}
          {tabBtn("estrategias", "ESTRATÉGIAS")}
          {tabBtn("resultados", "RESULTADOS")}
          {tabBtn("base", "BASE")}
          {tabBtn("config", "CONFIGURAÇÕES")}
          {tabBtn("readme", "READ ME")}
        </div>
      </header>

      <main style={{ width: "100%", maxWidth: "none", margin: 0, padding: "22px 28px 60px", boxSizing: "border-box" }}>
        {booting && (
          <div style={{ fontFamily: T.mono, color: T.faint, padding: 40, textAlign: "center" }}>
            Sincronizando com a base oficial da B3…
          </div>
        )}

        {/* ===================================================================
            v17 — BANNER DE BASE ATRASADA
            Antes isso era um "COTAHIST até 02/09" em cinza fraco no meio da
            barra, e um pregão inteiro sumiu sem ninguém notar. Agora é
            vermelho, ocupa a largura toda e diz o que fazer.
            =================================================================== */}
        {!booting && ds && baseAtrasada && (
          <div style={{
            border: `1px solid ${T.down}`, background: "rgba(239,68,68,.08)",
            borderRadius: 10, padding: "12px 16px", marginBottom: 16,
            fontSize: 13, lineHeight: 1.6,
          }}>
            <b style={{ color: T.down, fontFamily: T.mono, fontSize: 12, letterSpacing: .6 }}>
              ⚠ BASE ATRASADA
            </b>
            <div style={{ marginTop: 5, color: T.text }}>
              O COTAHIST vai até <b>{fmtDate(ultimoPregaoBase)}</b>, mas o último pregão fechado é{" "}
              <b>{fmtDate(pregaoEsperado)}</b>
              {faltamPregoes > 1 ? ` — faltam ${faltamPregoes} pregões.` : " — falta 1 pregão."}
            </div>
            <div style={{ marginTop: 5, color: T.dim, fontSize: 12.5 }}>
              O overnight dos ativos sem o pregão anterior não é calculado, para não virar
              movimento de dois dias disfarçado de gap. Para tapar o buraco: GitHub → Actions →
              Coleta diária COTAHIST → Run workflow → campo “Pregão específico”.
            </div>
          </div>
        )}

        {/* ===================================================================
            v35 — FAIXA DO TOPO, ENXUTA
            Taxa, impacto, piso, preço mínimo e janela foram para a aba
            CONFIGURAÇÕES. Aqui fica só o que muda a cada consulta — a data de
            referência — e uma linha com o que está valendo, com o atalho para
            mudar. A janela (2 sem, 1 mês, 3 meses...) saiu do cabeçalho: ela só
            mexia no ranking do OPERAR e nas três estratégias do motor de
            janela, que rendem pouco no backtest (0,06% a 0,10% por noite).
            =================================================================== */}
        {!booting && ds && (grupoTab === "operar" || grupoTab === "estrategias") && (
          <section style={{
            background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10,
            padding: "12px 18px", marginBottom: 16,
            display: "flex", flexWrap: "wrap", gap: "12px 26px", alignItems: "flex-end",
          }}>
            <div>
              <Field label="Data de referência">
                <SeletorPregao dates={ds.dates} value={refTs} onChange={setRefTs} />
              </Field>
            </div>
            <div style={{ flex: "1 1 360px", fontSize: 12, color: T.dim, lineHeight: 1.7 }}>
              <span style={{
                fontFamily: T.mono, fontSize: 9.5, letterSpacing: 2, textTransform: "uppercase",
                color: T.amber, opacity: 0.8, marginRight: 10,
              }}>valendo agora</span>
              piso <b style={{ color: T.text }}>R$ {fmtBRL(minVolMM)} MM</b>
              <span style={{ color: elegiveis.n < 20 ? T.amber : T.faint }}>
                {" "}({elegiveis.n} {elegiveis.n === 1 ? "ativo passa" : "ativos passam"})
              </span>
              {" · "}taxa <b style={{ color: T.text }}>{numBR(feePct, 3)}%</b>
              {" · "}preço mín. <b style={{ color: T.text }}>R$ {numBR(estPrecoMin, 2)}</b>
              {" · "}<b style={{ color: T.text }}>{estTopN}</b> papéis por estratégia
              {" · "}MIX com <b style={{ color: T.text }}>{cfg.queda}</b> papéis em dia de queda
              (mais de {cfg.limiar}% dos líquidos) e <b style={{ color: T.text }}>{cfg.normal}</b> nos demais
            </div>
            <button onClick={() => setGrupoTab("config")}
              style={{ ...btnStyle, padding: "7px 13px", fontSize: 12 }}>
              ⚙ CONFIGURAÇÕES
            </button>
          </section>
        )}

        {/* sub-abas de OPERAR e ESTRATÉGIAS */}
        {!booting && ds && (grupoTab === "operar" || grupoTab === "estrategias") && (
          <div style={{ display: "flex", gap: 7, marginBottom: 16, flexWrap: "wrap" }}>
            {grupoTab === "operar" && (
              <>
                {subBtn("executar", "EXECUTAR", subOperar, setSubOperar)}
                {subBtn("hoje", "RANKING E ALOCAÇÃO", subOperar, setSubOperar)}
              </>
            )}
            {grupoTab === "estrategias" && (
              <>
                {subBtn("estrategias", "SINAIS DO DIA", subEstr, setSubEstr)}
                {subBtn("comparar", "COMPARAR", subEstr, setSubEstr)}
                {subBtn("mesames", "MÊS A MÊS", subEstr, setSubEstr)}
              </>
            )}
          </div>
        )}

        {/* barra da base: sempre visível após boot */}
        {/* v27 — a barra da base era uma linha corrida de texto mono grudada
            à esquerda. Virou grade: cada número com o próprio rótulo, espalhados
            pela largura, e os botões ancorados à direita. */}
        {!booting && (
          <div className="bbar" style={{
            fontFamily: T.mono, fontSize: 12, color: T.dim, marginBottom: 18,
          }}>
            <div className="bstats">
            {ds ? (
              <>
                <Stat label="Ativos">{tickers.length}</Stat>
                <Stat label="Registros" color={T.dim}>{fmtBRL(totalRows)}</Stat>
                <Stat label="Período" color={T.dim}>
                  {fmtDate(ds.dates[0])} → {fmtDate(ds.dates[ds.dates.length - 1])}
                </Stat>
                {baseMeta?.ultimoPregao && (
                  <Stat label="COTAHIST até" color={T.dim}>
                    {baseMeta.ultimoPregao.split("-").reverse().join("/")}
                  </Stat>
                )}
                {aoVivo && (
                  <Stat label="Ao vivo" color={T.up}>
                    ● {aoVivo.n} ativos
                    {aoVivo.consultadoEm ? ` · ${new Date(aoVivo.consultadoEm).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" })}` : ""}
                    {aoVivo.estado && aoVivo.estado !== "REGULAR" ? ` · mercado ${aoVivo.estado}` : ""}
                  </Stat>
                )}
                {staleTickers > 0 && tab === "hoje" && (
                  <Stat label="Sem dados na data" color={T.amber}>
                    ⚠ {staleTickers} ativos
                  </Stat>
                )}
              </>
            ) : (
              <span>Base vazia — sincronize com a B3 ou carregue um CSV.</span>
            )}
            </div>
            <div className="bacts">
            {/* ações do dia a dia ficam sempre à mão */}
            <button style={{ ...btnStyle, color: T.up, borderColor: T.up }}
              onClick={() => buscarAoVivo()} disabled={buscandoVivo || sincronizando || !ds}
              title={mercadoAberto
                ? "busca o intraday do Yahoo para hoje, por cima do histórico da B3"
                : "fora do pregão: atualiza só pelo COTAHIST da B3"}>
              {buscandoVivo || sincronizando
                ? "buscando…"
                : mercadoAberto ? "● cotação de agora" : "● atualizar (fora do pregão)"}
            </button>
            <button style={{ ...btnStyle, color: T.amber, borderColor: T.amber }}
              onClick={() => sincronizarBase()} disabled={sincronizando}>
              {sincronizando ? "sincronizando…" : "↻ sincronizar base"}
            </button>
            {/* as raras vão para trás de um menu, para não competir com as duas acima */}
            <div style={{ position: "relative" }}>
              <button style={{ ...btnStyle, color: menuBase ? T.text : T.faint }}
                onClick={() => setMenuBase((v) => !v)} title="mais ações da base">
                ⋯ mais
              </button>
              {menuBase && (
                <div style={{
                  position: "absolute", right: 0, top: "calc(100% + 6px)", zIndex: 20,
                  background: T.panelSoft, border: `1px solid ${T.line}`, borderRadius: 8,
                  padding: 6, display: "flex", flexDirection: "column", gap: 4, minWidth: 200,
                  boxShadow: "0 8px 24px rgba(0,0,0,.45)",
                }}>
                  <button style={{ ...btnStyle, border: "none", textAlign: "left" }}
                    onClick={() => { setMenuBase(false); fileRef.current?.click(); }} disabled={parsing}>
                    {parsing ? "processando…" : "+ CSV manual"}
                  </button>
                  {ds && (
                    <button style={{ ...btnStyle, border: "none", textAlign: "left" }}
                      onClick={() => { setMenuBase(false); downloadCSV(buildConsolidatedCSV(storeRef.current),
                        `consolidado_overnight_${new Date().toISOString().slice(0, 10)}.csv`); }}>
                      ⬇ baixar consolidado
                    </button>
                  )}
                  {ds && (
                    <button style={{ ...btnStyle, border: "none", textAlign: "left", color: confirmClear ? T.down : T.faint }}
                      onClick={handleClear}>
                      {confirmClear ? "confirmar limpeza?" : "limpar base"}
                    </button>
                  )}
                </div>
              )}
            </div>
            </div>
          </div>
        )}
        <input ref={fileRef} type="file" accept=".csv,.txt" multiple style={{ display: "none" }}
          onChange={(e) => { handleFiles(e.target.files); e.target.value = ""; }} />

        {mergeMsg && (
          <div style={{
            border: `1px solid ${T.line}`, background: T.panel, borderRadius: 8,
            padding: "9px 14px", marginBottom: 16, fontFamily: T.mono, fontSize: 12, color: T.up,
          }}>{mergeMsg}</div>
        )}
        {baseErro && (
          <div style={{
            border: `1px solid ${T.down}`, background: T.panel, borderRadius: 8,
            padding: "9px 14px", marginBottom: 16, fontFamily: T.mono, fontSize: 12, color: T.down,
          }}>{baseErro} — os dados já carregados seguem disponíveis.</div>
        )}
        {saveWarn && (
          <div style={{
            border: `1px solid ${T.down}`, background: T.panel, borderRadius: 8,
            padding: "9px 14px", marginBottom: 16, fontFamily: T.mono, fontSize: 12, color: T.down,
          }}>{saveWarn}</div>
        )}

        {/* zona de upload quando vazio */}
        {!booting && !ds && (
          <div
            onClick={() => fileRef.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); handleFiles(e.dataTransfer.files); }}
            style={{
              border: `1.5px dashed ${T.line}`, borderRadius: 12, padding: "70px 30px",
              textAlign: "center", cursor: "pointer", background: T.panel,
            }}
          >
            <div style={{ fontFamily: T.mono, fontSize: 13, color: T.amber, letterSpacing: 1.5, marginBottom: 10 }}>
              {parsing ? "PROCESSANDO..." : "BASE VAZIA"}
            </div>
            <div style={{ color: T.dim, fontSize: 14, maxWidth: 640, margin: "0 auto", lineHeight: 1.6 }}>
              A base oficial não pôde ser lida. Ela é publicada em
              <code style={{ fontFamily: T.mono, color: T.faint, fontSize: 12 }}> {GH_USUARIO}/{GH_REPO} · public/base_b3.json</code> pela
              rotina de coleta do COTAHIST. Verifique se o repositório está público
              e se a carga inicial já rodou no GitHub Actions.
              <div style={{ marginTop: 14 }}>
                <button style={{ ...btnStyle, color: T.amber, borderColor: T.amber, marginRight: 8 }}
                  onClick={(e) => { e.stopPropagation(); sincronizarBase(); }} disabled={sincronizando}>
                  {sincronizando ? "sincronizando…" : "↻ tentar de novo"}
                </button>
                <button style={btnStyle} onClick={(e) => { e.stopPropagation(); fileRef.current?.click(); }}>
                  + carregar CSV manualmente
                </button>
              </div>
              <div style={{ marginTop: 14, fontSize: 12.5, color: T.faint }}>
                Formato aceito no CSV manual: Ativo;Data;Abertura;Máxima;Mínima;Fechamento;Volume R$[;Quantidade].
                Overnight = abertura(D) ÷ fechamento(D−1) − 1 − taxa.
              </div>
            </div>
          </div>
        )}

        {/* ======================= ABA OPERAÇÃO ======================= */}
        {ds && tab === "hoje" && (
          <>
            <section style={{
              background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10,
              padding: "16px 18px", marginBottom: 20,
            }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 26, alignItems: "flex-start" }}>

                {/* v17: período analisado, taxa e impacto subiram para a faixa
                    fixa do topo. Aqui ficam só os filtros do universo. */}
                <Grupo titulo="Quem entra na lista">
                  {/* v26 — o piso de liquidez subiu para o cabeçalho: ele vale para
                      o app inteiro e não podia ter uma caixa por aba. */}
                  <Field label="Volume mín. (R$ MM)">
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ fontFamily: T.mono, fontSize: 13.5, color: T.amber }}>{fmtBRL(minVolMM)}</span>
                      <span style={{ fontSize: 11, color: T.faint }}>em CONFIGURAÇÕES</span>
                    </div>
                  </Field>
                  {/* v35 — a janela saiu do cabeçalho; só este ranking (e o motor
                      antigo do COMPARAR) usa ela */}
                  <Field label="Janela">
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ fontFamily: T.mono, fontSize: 13.5, color: T.amber }}>{lbDays}</span>
                      <span style={{ fontSize: 11, color: T.faint }}>pregões · em CONFIGURAÇÕES</span>
                    </div>
                  </Field>
                  <Field label="Top N">
                    <input type="number" min="1" max="60" value={topN} onChange={(e) => setTopN(Math.max(1, +e.target.value || 30))} style={{ ...inputStyle, width: 70 }} />
                  </Field>
                  <Field label="Ordenar por">
                    <div style={{ display: "flex", gap: 6 }}>
                      <Chip active={criterio === "media"} onClick={() => setCriterio("media")}>Média/dia</Chip>
                      <Chip active={criterio === "aparada"} onClick={() => setCriterio("aparada")}>Média aparada</Chip>
                      <Chip active={criterio === "win"} onClick={() => setCriterio("win")}>Win</Chip>
                    </div>
                  </Field>
                </Grupo>

              </div>
            </section>

            <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 330px", gap: 20, alignItems: "start" }}
              className="grid-main">
              <style>{`@media(max-width:960px){.grid-main{grid-template-columns:1fr!important}}`}</style>

              <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, overflow: "hidden" }}>
                <div style={{ padding: "14px 18px", borderBottom: `1px solid ${T.line}`, display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
                  <div>
                    <span style={{ fontWeight: 650, fontSize: 15 }}>Ranking e alocação da noite</span>
                    <span style={{ fontFamily: T.mono, fontSize: 11.5, color: T.faint, marginLeft: 10 }}>
                      últimos {rank?.windowDates?.length ?? lbDays} pregões até {refDate ? fmtDate(refTs) : "—"}
                    </span>
                  </div>
                  <span style={{ fontFamily: T.mono, fontSize: 11.5, color: T.faint }}>
                    {rank?.rows.length ?? 0} ativos elegíveis
                  </span>
                </div>
                {sizing && (
                  <div style={{
                    padding: "10px 18px", borderBottom: `1px solid ${T.line}`, display: "flex",
                    flexWrap: "wrap", gap: 16, fontFamily: T.mono, fontSize: 12, alignItems: "baseline",
                  }}>
                    <span style={{ color: T.text }}>
                      Sugestão: <span style={{ color: T.amber, fontWeight: 700 }}>R$ {fmtBRL(sizing.total)}</span> em {sizing.nUsados} ativos
                    </span>
                    <span style={{ color: T.faint }}>impacto máx {maxImpact.toLocaleString("pt-BR")}% do vol. médio por papel</span>
                    {rank?.ibovVar != null && (
                      <span style={{ color: rank.ibovVar >= 0 ? T.up : T.down }}>
                        {benchLabel} no período: {fmtPct(rank.ibovVar, 2)}
                      </span>
                    )}
                    {!benchObj && (
                      <span style={{ color: T.faint }}>
                        (carregue IBOV/BOVA11 ou configure um benchmark para habilitar os comparativos)
                      </span>
                    )}
                    {marked.size > 0 && (() => {
                      const tot = rank.rows.filter((r) => marked.has(r.ativo))
                        .reduce((s, r) => s + (sizing.alloc.get(r.ativo)?.valor ?? 0), 0);
                      return (
                        <>
                          <span style={{ color: T.up }}>
                            ★ {marked.size} marcados = R$ {fmtBRL(tot)}
                          </span>
                          <button
                            onClick={() => {
                              setMarked(new Set());
                              window.storage.set("ovr3:marcados", "[]").catch(() => {});
                            }}
                            style={{ ...btnStyle, padding: "3px 10px", fontSize: 11, color: T.faint }}>
                            desmarcar tudo
                          </button>
                        </>
                      );
                    })()}
                  </div>
                )}
                {(() => {
                  // definição das colunas: label, alinhamento, chave de ordenação e render
                  const COLS = {
                    mark:    { label: "★", al: "left", sort: null },
                    idx:     { label: "#", al: "left", sort: null },
                    ativo:   { label: "ATIVO", al: "left", sort: null },
                    media:   { label: "MÉDIA/DIA", al: "right", sort: (r) => r.mean },
                    aparada: { label: "MÉDIA APARADA", al: "right", sort: (r) => r.aparada ?? -1e9 },
                    maxDia:  { label: "MELHOR DIA", al: "right", sort: (r) => r.maxDia },
                    win:     { label: "WIN", al: "right", sort: (r) => r.win },
                    comp:    { label: "COMPOSTO", al: "right", sort: (r) => r.comp },
                    maxDD:   { label: "MAX DD", al: "right", sort: (r) => r.maxDD },
                    stockVar:{ label: "AÇÃO PERÍODO", al: "right", sort: (r) => r.stockVar },
                    volMed:  { label: "VOL MÉD 20d (MM)", al: "right", sort: (r) => r.volMed },
                    cap:     { label: `CAP ${maxImpact.toLocaleString("pt-BR")}%`, al: "right", sort: null },
                    sugestao:{ label: "SUGESTÃO (R$)", al: "right", sort: (r) => sizing?.alloc.get(r.ativo)?.valor ?? -1 },
                    acoes:   { label: "AÇÕES", al: "right", sort: null },
                    curva:   { label: "CURVA", al: "right", sort: null },
                  };
                  const base = rank?.rows ?? [];
                  const subset = showAll ? base : base.slice(0, topN);
                  let displayRows = subset.map((r, i) => ({ r, rankIdx: i }));
                  if (viewSort && COLS[viewSort.key]?.sort) {
                    const k = COLS[viewSort.key].sort;
                    displayRows = displayRows.slice().sort((a, b) =>
                      viewSort.dir === "desc" ? k(b.r) - k(a.r) : k(a.r) - k(b.r));
                  }
                  /* Ordenação em duas camadas. A de cima é a sua intenção sobre o
                     papel: marcado sobe, excluído desce. A de baixo é a ordenação
                     escolhida na coluna, que continua valendo integralmente DENTRO
                     de cada faixa — por isso a melhor média de um não marcado só
                     aparece depois da pior média de um marcado.
                     Marcado + excluído ao mesmo tempo desce: excluir é a decisão
                     mais recente e mais deliberada.
                     O sort do JS é estável, então a ordem escolhida acima sobrevive. */
                  const faixa = (ativo) =>
                    excluidos.has(ativo) ? 2 : marked.has(ativo) ? 0 : 1;
                  if (marked.size > 0 || excluidos.size > 0) {
                    displayRows = displayRows
                      .slice()
                      .sort((a, b) => faixa(a.r.ativo) - faixa(b.r.ativo));
                  }
                  // largura fixa das colunas de identidade, para poder grudá-las
                  const FIXAS = { mark: 66, idx: 44, ativo: 92 };
                  const offsets = {};
                  let acc = 0;
                  for (const id of colOrder) {
                    if (FIXAS[id] == null) break;   // só gruda enquanto forem contíguas no início
                    offsets[id] = acc;
                    acc += FIXAS[id];
                  }
                  const grudar = (id, fundo) => offsets[id] == null ? {} : {
                    position: "sticky", left: offsets[id], zIndex: 2,
                    width: FIXAS[id], minWidth: FIXAS[id],
                    background: fundo,
                    boxShadow: offsets[id] + FIXAS[id] === acc ? `1px 0 0 ${T.line}` : "none",
                  };

                  const renderCell = (id, r, rankIdx, ctx) => {
                    const { al, isMarked, isExcluido, acoes, fundoLinha } = ctx;
                    const tdBase = {
                      padding: "8px 12px", textAlign: COLS[id].al, whiteSpace: "nowrap",
                      ...grudar(id, fundoLinha),
                    };
                    switch (id) {
                      case "mark": return (
                        <td key={id} style={{ padding: "8px 6px 8px 12px", display: "flex", alignItems: "center", gap: 6, ...grudar(id, fundoLinha) }}>
                          <input type="checkbox" checked={isMarked} onChange={() => toggleMark(r.ativo)}
                            style={{ accentColor: T.up, width: 15, height: 15, cursor: "pointer" }}
                            title="marcar para operar hoje" />
                          <button
                            onClick={(e) => { e.stopPropagation(); toggleExcluido(r.ativo); }}
                            title={isExcluido ? "voltar a mostrar este ativo normalmente" : "excluir da visualização (não sai dos cálculos)"}
                            style={{
                              border: "none", background: "none", cursor: "pointer",
                              color: isExcluido ? T.down : T.faint,
                              fontSize: 13, lineHeight: 1, padding: 2,
                            }}>
                            {isExcluido ? "↺" : "✕"}
                          </button>
                        </td>);
                      case "idx": return <td key={id} style={{ ...tdBase, color: T.faint }}>{rankIdx + 1}</td>;
                      case "ativo": return (
                        <td key={id} style={{ ...tdBase, fontWeight: 700, color: isMarked ? T.up : al ? T.amber : T.text, cursor: "pointer" }}
                          onClick={() => { setTickerSel(r.ativo); setTab("base"); }}
                          title="ver histórico do ativo">{r.ativo}</td>);
                      case "media": return <td key={id} style={{ ...tdBase, color: r.mean >= 0 ? T.up : T.down }}>{fmtPct(r.mean, 3)}</td>;
                      case "win": return <td key={id} style={{ ...tdBase, color: T.dim }}>{fmtPct(r.win, 0)}</td>;
                      case "aparada": {
                        // divergência grande entre média e aparada = resultado carregado por extremos
                        const div = r.aparada != null && r.mean !== 0 && r.aparada < r.mean * 0.5;
                        return (
                          <td key={id} style={{ ...tdBase, color: r.aparada == null ? T.faint : r.aparada >= 0 ? T.up : T.down }}
                            title={div
                              ? "bem abaixo da média simples: o resultado do período depende dos pregões extremos"
                              : "média dos 10% centrais, descartando melhores e piores pregões da janela"}>
                            {r.aparada == null ? "—" : fmtPct(r.aparada, 3)}{div ? " ⚠" : ""}
                          </td>);
                      }
                      case "maxDia": {
                        // quanto do resultado composto veio do melhor pregão sozinho
                        const dominante = r.comp > 0 && r.maxDia / r.comp >= 0.6;
                        return (
                          <td key={id} style={{ ...tdBase, color: dominante ? T.amber : T.dim }}
                            title={dominante
                              ? `Atenção: o melhor pregão sozinho responde por ${Math.round((r.maxDia / r.comp) * 100)}% do resultado composto do período.`
                              : "maior resultado overnight em um único pregão da janela"}>
                            {fmtPct(r.maxDia, 2)}{dominante ? " ⚠" : ""}
                          </td>);
                      }
                      case "comp": return <td key={id} style={{ ...tdBase, color: r.comp >= 0 ? T.up : T.down, fontWeight: 600 }}>{fmtPct(r.comp, 1)}</td>;
                      case "maxDD": return <td key={id} style={{ ...tdBase, color: T.down }}>{fmtPct(r.maxDD, 1)}</td>;
                      case "stockVar": return (
                        <td key={id} style={{ ...tdBase, color: r.stockVar >= 0 ? T.up : T.down }}
                          title="variação da ação (fechamento a fechamento) no período">{fmtPct(r.stockVar, 1)}</td>);
                      case "volMed": return <td key={id} style={{ ...tdBase, color: T.dim }}>{fmtBRL(r.volMed / 1e6)}</td>;
                      case "cap": return <td key={id} style={{ ...tdBase, color: T.faint }}>{fmtBRL((r.volMed * maxImpact) / 100 / 1000)}k</td>;
                      case "sugestao": return (
                        <td key={id} style={{ ...tdBase, color: al ? T.text : T.faint, fontWeight: al ? 700 : 400 }}>
                          {al ? fmtBRL(al.valor) : "—"}</td>);
                      case "acoes": return (
                        <td key={id} style={{ ...tdBase, color: al ? T.text : T.faint }}
                          title={al && r.lastClose ? `fechamento R$ ${numBR(r.lastClose)} em ${fmtDate(r.lastTs)}` : undefined}>
                          {acoes != null ? fmtBRL(acoes) : "—"}</td>);
                      case "curva": return <td key={id} style={{ padding: "6px 12px" }}><Spark curve={r.curve} /></td>;
                      default: return null;
                    }
                  };
                  return (
                    <div style={{ overflowX: "auto" }}>
                      <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: T.mono, fontSize: 12.5 }}>
                        <thead>
                          <tr style={{ color: T.faint, fontSize: 10.5, letterSpacing: 1 }}>
                            {colOrder.map((id) => {
                              const cdef = COLS[id];
                              const sortable = !!cdef.sort;
                              const active = viewSort?.key === id;
                              return (
                                <th key={id}
                                  draggable
                                  onDragStart={(e) => { dragCol.current = id; e.dataTransfer.effectAllowed = "move"; }}
                                  onDragOver={(e) => e.preventDefault()}
                                  onDrop={(e) => { e.preventDefault(); moveCol(dragCol.current, id); dragCol.current = null; }}
                                  onClick={sortable ? () => headerSort(id) : undefined}
                                  title={sortable
                                    ? "clique: ordena ▼ / ▲ · arraste para mover a coluna"
                                    : "arraste para mover a coluna"}
                                  style={{
                                    textAlign: cdef.al, padding: "9px 12px",
                                    borderBottom: `1px solid ${T.line}`, whiteSpace: "nowrap",
                                    cursor: sortable ? "pointer" : "grab", userSelect: "none",
                                    color: active ? T.amber : T.faint,
                                    ...grudar(id, T.panel), zIndex: offsets[id] != null ? 3 : 1,
                                  }}>
                                  {cdef.label}{active ? (viewSort.dir === "desc" ? " ▼" : " ▲") : ""}
                                </th>
                              );
                            })}
                          </tr>
                        </thead>
                        <tbody>
                          {displayRows.map(({ r, rankIdx }) => {
                            const inTop = rankIdx < topN;
                            const al = sizing?.alloc.get(r.ativo);
                            const isMarked = marked.has(r.ativo);
                            const isExcluido = excluidos.has(r.ativo);
                            let acoes = null;
                            if (al && r.lastClose > 0) {
                              const bruto = al.valor / r.lastClose;
                              const lote = Math.floor(bruto / 100) * 100;
                              acoes = lote >= 100 ? lote : Math.floor(bruto);
                            }
                            const fundoLinha = isMarked ? "#16241F" : T.panel;
                            const ctx = { al, isMarked, isExcluido, acoes, fundoLinha };
                            return (
                              <tr key={r.ativo} className="rowhover" style={{
                                borderLeft: isMarked ? `3px solid ${T.up}` : al ? `3px solid ${T.amber}` : "3px solid transparent",
                                background: fundoLinha,
                                opacity: isExcluido ? 1 : (inTop || isMarked ? 1 : 0.5),
                                // exclusão é só cosmética: risca e desatura a linha inteira,
                                // sem tirar o ativo de nenhum cálculo (ranking, alocação,
                                // backtest e sinais continuam considerando ele normalmente).
                                filter: isExcluido ? "grayscale(1) opacity(0.45)" : "none",
                                textDecoration: isExcluido ? "line-through" : "none",
                              }}>
                                {colOrder.map((id) => renderCell(id, r, rankIdx, ctx))}
                              </tr>
                            );
                          })}
                          {rank && rank.rows.length === 0 && (
                            <tr><td colSpan={16} style={{ padding: "26px 18px", color: T.faint, textAlign: "center", fontFamily: T.sans, fontSize: 13.5 }}>
                              Nenhum ativo elegível nessa janela. Reduza o volume mínimo ou aumente a janela — janelas curtas exigem que o ativo tenha negociado em pelo menos 70% dos pregões.
                            </td></tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  );
                })()}
                {rank && rank.rows.length > topN && (
                  <button onClick={() => setShowAll((s) => !s)} style={{
                    width: "100%", padding: "10px", background: "transparent", border: "none",
                    borderTop: `1px solid ${T.line}`, color: T.faint, cursor: "pointer",
                    fontFamily: T.mono, fontSize: 11.5, letterSpacing: 1,
                  }}>
                    {showAll ? `MOSTRAR SÓ O TOP ${topN}` : `MOSTRAR TODOS OS ${rank.rows.length}`}
                  </button>
                )}

                {dowGuide && (
                  <div style={{
                    borderTop: `1px solid ${T.line}`,
                    background: dowGuide.warn ? T.amberSoft : "transparent",
                    padding: "12px 18px",
                    fontSize: 13.5, lineHeight: 1.55, color: dowGuide.warn ? T.amber : T.dim,
                  }}>
                    <span style={{ fontFamily: T.mono, fontSize: 11, letterSpacing: 1.5, marginRight: 10, color: dowGuide.warn ? T.amber : T.faint }}>
                      MONTAGEM DE {DOW[refDow]?.toUpperCase()}
                    </span>
                    {dowGuide.text}
                  </div>
                )}
              </section>

              <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
                <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: "14px 16px" }}>
                  <div style={{ fontWeight: 650, fontSize: 14, marginBottom: 8 }}>Estratégias de hoje</div>
                  <div style={{ fontSize: 12, color: T.dim, lineHeight: 1.6, marginBottom: 12 }}>
                    O que cada estratégia apontou no pregão de {refDate ? fmtDate(refTs) : "—"}.
                    Mesma mecânica do ranking ao lado — compra no leilão de fechamento, venda na
                    abertura seguinte — só que escolhendo o papel por outros critérios.
                  </div>
                  {!indPack && (
                    <div style={{ fontSize: 12, color: T.faint }}>Base sem histórico suficiente.</div>
                  )}
                  {indPack && recs?.erro && (
                    <div style={{ fontSize: 12, color: T.faint }}>{recs.erro}</div>
                  )}
                  {indPack && recs && !recs.erro && (
                    <>
                      {recs.listas.map((L) => (
                        <div key={L.est.id} style={{ padding: "9px 0", borderTop: `1px solid ${T.line}` }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                            <span style={{ width: 8, height: 8, borderRadius: 8, background: L.est.cor, flexShrink: 0 }} />
                            <span style={{ fontSize: 12.5, fontWeight: 600 }}>{L.est.nome}</span>
                          </div>
                          <div style={{ fontFamily: T.mono, fontSize: 12.5, color: L.dormindo ? T.faint : T.text, marginTop: 4, lineHeight: 1.5 }}>
                            {L.dormindo
                              ? "dormindo — regime não ocorreu"
                              : L.itens.length === 0
                                ? "nenhum papel passou"
                                : L.itens.slice(0, 4).map((x) => x.ativo).join("  ")}
                          </div>
                        </div>
                      ))}
                      <div style={{ paddingTop: 12, marginTop: 4, borderTop: `1px solid ${T.line}` }}>
                        <button onClick={() => setTab("estrategias")} style={{ ...btnStyle, marginRight: 8 }}>
                          ver o porquê →
                        </button>
                        <button onClick={() => setTab("executar")} style={{ ...btnStyle, borderColor: T.amber, color: T.amber }}>
                          ordens da noite →
                        </button>
                      </div>
                    </>
                  )}
                </section>

                <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: "14px 16px" }}>
                  {/* PROPOSTA: texto de referência que não muda nunca fica recolhido */}
                  <div onClick={() => setVerBacktest((v) => !v)}
                    style={{ fontWeight: 650, fontSize: 14, cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span>O que o backtest mostrou por janela</span>
                    <span style={{ color: T.faint, fontFamily: T.mono, fontSize: 12 }}>{verBacktest ? "▾" : "▸"}</span>
                  </div>
                  {!verBacktest && (
                    <div style={{ fontSize: 11.5, color: T.faint, marginTop: 6 }}>
                      janelas extremas funcionam · 2 sem e 12 meses são as boas
                    </div>
                  )}
                  {verBacktest && (
                  <>
                  <div style={{ fontSize: 12, color: T.dim, lineHeight: 1.6, marginTop: 10 }}>
                    Walk-forward sem look-ahead (jul/25 → fev/26):
                  </div>
                  <table style={{ width: "100%", fontFamily: T.mono, fontSize: 11.5, marginTop: 10, borderCollapse: "collapse" }}>
                    <tbody>
                      {[
                        ["2 sem · re-rank diário", "+0,115%/d", "melhor janela", T.up],
                        ["12 meses · re-rank diário", "+0,090%/d", "boa alternativa", T.up],
                        ["3–6 meses", "fraco", "evitar", T.faint],
                      ].map(([a, b, c, cor]) => (
                        <tr key={a} style={{ borderTop: `1px solid ${T.line}` }}>
                          <td style={{ padding: "6px 0", color: T.dim }}>{a}</td>
                          <td style={{ padding: "6px 0", textAlign: "right", color: cor }}>{b}</td>
                          <td style={{ padding: "6px 0 6px 10px", textAlign: "right", color: T.faint }}>{c}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div style={{ fontSize: 11.5, color: T.faint, lineHeight: 1.55, marginTop: 10 }}>
                    Extremos funcionam; janelas intermediárias, não. Como a posição é zerada toda manhã,
                    trocar a cesta diariamente não custa nada.
                  </div>
                  </>
                  )}
                </section>

                <div style={{ fontSize: 11, color: T.faint, lineHeight: 1.6, padding: "0 4px" }}>
                  Estatísticas descritivas do seu próprio histórico — não é recomendação de investimento.
                  Resultado passado não garante regime futuro.
                </div>
              </div>
            </div>
          </>
        )}

        {/* ======================= ABA ATIVOS ======================= */}


        {/* ============== v14: EXECUTAR (tela enxuta de ordens) ============== */}
        {ds && tab === "executar" && (
          <div style={{ display: "grid", gap: 14 }}>
            {!indPack && (
              <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: 16, fontSize: 13, color: T.dim }}>
                Base pequena demais. São necessários 150 pregões para os indicadores.
              </section>
            )}
            {indPack && recs?.erro && (
              <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: 16, fontSize: 13, color: T.dim }}>
                {recs.erro}
              </section>
            )}
            {indPack && recs && !recs.erro && (() => {
              /* v33 — cada papel começa em R$ 10.000 (APORTE_PADRAO); o que você digitar vale por cima. */
              const lote = (valor, preco) => {
                if (!(valor > 0) || !(preco > 0)) return null;
                const qtd = Math.floor(valor / preco / 100) * 100;
                return qtd >= 100 ? qtd : 0;
              };
              /* v20 — o valor é por ESTRATÉGIA + papel. Seguindo duas carteiras que
                 apontam o mesmo ticker, são duas decisões de aporte, não uma. */
              const chaveAporte = (id, ativo) => `${id}::${ativo}`;
              /* v33 — sem nada digitado vale o padrão (R$ 10.000). Campo
                 apagado de propósito fica vazio (null) e não entra na conta. */
              const valorDe = (k) => (k in aportes ? aportes[k] : APORTE_PADRAO);
              const totalDe = (c) => c.itens.reduce((s, x) => {
                const q = lote(valorDe(chaveAporte(c.id, x.ativo)), x.preco);
                return s + (q ? q * x.preco : 0);
              }, 0);
              const total = carteirasSel.reduce((s, c) => s + totalDe(c), 0);
              const panico = recs.mercado.amplitude > 0.60;
              const hojeTs = tsPregao(new Date());
              const ehHoje = refTs === hojeTs;
              /* Três situações distintas, e o app precisa dizer em qual está:
                 AO VIVO     — é hoje, dá para mandar a ordem no fechamento
                 JÁ PASSOU   — o fechamento foi, a abertura de venda ainda não
                 RESOLVIDA   — a abertura seguinte já está na base, tem resultado */
              const resolvida = carteirasSel.some((c) => c.resultado);
              const estado = resolvida ? "resolvida" : (ehHoje ? "aovivo" : "passou");
              const dataLonga = (ts) => ts == null ? "—" :
                new Date(ts).toLocaleDateString("pt-BR",
                  { timeZone: "UTC", weekday: "short", day: "2-digit", month: "2-digit" });
              const cor = { aovivo: T.up, passou: T.amber, resolvida: T.dim }[estado];
              const rotulo = {
                aovivo: "ORDEM PARA HOJE",
                passou: "ORDEM QUE ERA PARA TER SIDO FEITA",
                resolvida: "OPERAÇÃO ENCERRADA",
              }[estado];

              /* Mesmo papel em mais de uma carteira marcada. Não é erro — é
                 exposição dobrada, e o operador precisa ver isso antes de
                 digitar o valor nos dois lugares. */
              const ondeAparece = new Map();
              for (const c of carteirasSel)
                for (const it of c.itens) {
                  const arr = ondeAparece.get(it.ativo) ?? [];
                  arr.push(c);
                  ondeAparece.set(it.ativo, arr);
                }
              const repetidos = Array.from(ondeAparece.entries()).filter(([, v]) => v.length > 1);
              const nOrdens = carteirasSel.reduce((s, c) => s + c.itens.length, 0);

              /* ---- cartão de ordem, o mesmo para qualquer estratégia ---- */
              const cartaoOrdem = (c, x, k) => {
                const outras = (ondeAparece.get(x.ativo) ?? []).filter((o) => o.id !== c.id);
                const tambem = (x.porques ?? []).filter((p) => p.id !== c.id);
                const kA = chaveAporte(c.id, x.ativo);
                const valor = valorDe(kA);
                const qtd = lote(valor, x.preco);
                const impacto = qtd && x.volMed > 0 ? (qtd * x.preco) / x.volMed * 100 : 0;
                const itemEnviado = acompItens.find((it) => it.ticker === x.ativo && it.estrategiaId === c.id && it.dataEnvio === refTs);
                const enviado = !!itemEnviado;
                return (
                  <div key={x.ativo} style={{ padding: "13px 0 3px", borderTop: `1px solid ${T.line}` }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 10 }}>
                      <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
                        <span style={{ color: T.faint, fontFamily: T.mono, fontSize: 13 }}>{k + 1}</span>
                        <span style={{ fontFamily: T.mono, fontSize: 20, fontWeight: 700, cursor: "pointer" }}
                          onClick={() => { setTickerSel(x.ativo); setTab("base"); }}>{x.ativo}</span>
                        {x.cruzado && (
                          <span style={{
                            fontSize: 10, fontFamily: T.mono, padding: "2px 7px", borderRadius: 20,
                            border: `1px solid ${T.amber}`, color: T.amber,
                          }}>CONFIRMADO POR 2 FAMÍLIAS</span>
                        )}
                        {outras.length > 0 && (
                          <span style={{
                            fontSize: 10, fontFamily: T.mono, padding: "2px 7px", borderRadius: 20,
                            border: `1px solid ${T.down}88`, color: T.down,
                          }}>TAMBÉM EM {outras.map((o) => o.nome.toUpperCase()).join(" · ")}</span>
                        )}
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                        <div style={{ textAlign: "right" }}>
                          <div style={{ fontSize: 11, color: T.faint, letterSpacing: .4 }}>FECHAMENTO</div>
                          <div style={{ fontFamily: T.mono, fontSize: 17, fontWeight: 700 }}>
                            R$ {numBR(x.preco)}
                          </div>
                          {/* v17: sem isso, durante o pregão esse número é a cotação
                              viva do Yahoo e parece fechamento definitivo */}
                          <div style={{ fontSize: 9.5, fontFamily: T.mono, color: precoAindaProvisorio(refTs) ? T.amber : T.up }}>
                            {precoAindaProvisorio(refTs) ? "⏳ provisório — muda no leilão" : "✓ COTAHIST"}
                          </div>
                        </div>
                        <button
                          onClick={() => enviarAcompanhamento(x.ativo, c.id, c.nome, x.preco, refTs, valor ?? null, valor > 0 ? (qtd ?? 0) : null)}
                          title={precoAindaProvisorio(refTs)
                            ? "Vai para RESULTADOS com o preço de agora, marcado como provisório. O COTAHIST corrige sozinho à noite."
                            : "Vai para RESULTADOS com o fechamento oficial da B3."}
                          style={{
                            ...btnStyle, padding: "5px 10px", fontSize: 11,
                            color: enviado ? T.up : T.faint, borderColor: enviado ? T.up : T.line,
                          }}>
                          {enviado ? "✓ acompanhando" : "★ acompanhar"}
                        </button>
                      </div>
                    </div>

                    {/* o porquê, em uma linha */}
                    <div style={{ fontSize: 12.5, color: T.dim, marginTop: 9, lineHeight: 1.6 }}>
                      {[
                        /* O movimento do dia aparece SEMPRE, inclusive quando é
                           positivo. Esconder a alta fazia parecer que a lista só
                           tinha papel em queda, o que não é verdade nem é o critério. */
                        Number.isFinite(x.varDia)
                          ? (x.gapHoje > 0.002 && x.intraHoje < -0.002 && x.varDia > 0
                            ? `abriu ${fmtPct(x.gapHoje, 1)} e devolveu, fechando ${fmtPct(x.varDia, 1)}`
                            : `${x.varDia >= 0 ? "subiu" : "caiu"} ${fmtPct(Math.abs(x.varDia), 1)} hoje`)
                          : null,
                        x.ibs != null && x.ibs <= 0.25 ? `fechou a ${Math.round(x.ibs * 100)}% do fundo do dia` : null,
                        x.ibs != null && x.ibs >= 0.60 ? `fechou a ${Math.round(x.ibs * 100)}% do topo do dia` : null,
                        x.rsi14 != null && x.rsi14 < 40 ? `RSI em ${Math.round(x.rsi14)}` : null,
                        x.pos60 != null && x.pos60 < 0.30 ? `no piso dos últimos 3 meses` : null,
                        x.pctB != null && x.pctB < 0.20 ? `furou a banda de Bollinger` : null,
                        x.ovWin120 != null && x.ovWin120 > 0.55 ? `abre em alta em ${Math.round(x.ovWin120 * 100)}% das noites` : null,
                        x.placar != null ? `placar ${Math.round(x.placar * 100)}` : null,
                      ].filter(Boolean).join(" · ") || "entrou pelo placar combinado"}
                    </div>
                    {tambem.length > 0 && (
                      <div style={{ fontSize: 11.5, color: T.faint, marginTop: 5 }}>
                        {c.combinada ? "apontado por: " : "também apontado por: "}
                        {tambem.map((p) => p.nome).join(" · ")}
                      </div>
                    )}

                    {/* quanto pôr é decisão sua; a conversão em ações é minha */}
                    <div style={{ marginTop: 10, display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
                      <span style={{ fontSize: 12, color: T.faint }}>vou pôr R$</span>
                      <input type="number" step="1000" min="0" inputMode="numeric"
                        value={valor ?? ""} placeholder="—"
                        onChange={(e) => {
                          const v = e.target.value;
                          const num = v === "" ? null : +v;
                          setAportes((a) => ({ ...a, [kA]: num }));
                          /* v33 — já marcado em ★: o RESULTADOS acompanha a mudança */
                          if (itemEnviado) atualizarItemAcomp(itemEnviado.id, {
                            valorInvestido: num > 0 ? num : null,
                            qtd: num > 0 ? (lote(num, itemEnviado.precoEntrada ?? x.preco) ?? 0) : null,
                          });
                        }}
                        style={{ ...inputStyle, width: 120, fontSize: 14 }} />
                      {qtd === null ? null : qtd === 0 ? (
                        <span style={{ fontSize: 12.5, color: T.down }}>
                          não dá 1 lote — mínimo R$ {fmtBRL(Math.ceil(x.preco * 100))}
                        </span>
                      ) : (
                        <span style={{ fontSize: 13.5, color: T.up, fontFamily: T.mono, fontWeight: 700 }}>
                          comprar {fmtBRL(qtd)} ações
                          <span style={{ color: T.dim, fontWeight: 400, fontFamily: "inherit" }}>
                            {" "}= R$ {fmtBRL(qtd * x.preco)}
                            {impacto > 0.5 && (
                              <span style={{ color: T.amber }}> · {numBR(impacto, 2)}% do volume médio</span>
                            )}
                          </span>
                        </span>
                      )}
                    </div>
                    {x.realizado != null && (
                      <div style={{
                        marginTop: 9, paddingTop: 9, borderTop: `1px solid ${T.line}`,
                        fontSize: 12.5, display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8,
                      }}>
                        <span style={{ color: T.dim }}>
                          vendido a R$ {x.precoVenda != null ? numBR(x.precoVenda) : "—"} na abertura
                          {x.gapBruto != null && (
                            <span style={{ color: T.faint }}>
                              {" "}· gap {fmtPct(x.gapBruto, 2)} − taxa {numBR(feePct, 3)}%
                            </span>
                          )}
                        </span>
                        <span style={{ fontFamily: T.mono, fontWeight: 700, color: x.realizado >= 0 ? T.up : T.down }}
                          title="resultado já líquido da taxa por operação">
                          {fmtPct(x.realizado, 2)}
                        </span>
                      </div>
                    )}
                  </div>
                );
              };

              return (
                <>
                  {/* cabeçalho: quem compra quando, quem vende quando */}
                  <section style={{ background: T.panel, border: `1px solid ${cor}55`, borderRadius: 10, padding: "16px 18px" }}>
                    <div style={{ fontSize: 11, color: cor, letterSpacing: .6, fontWeight: 650 }}>{rotulo}</div>

                    <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", margin: "12px 0 4px" }}>
                      <div style={{ flex: "1 1 190px" }}>
                        <div style={{ fontSize: 11, color: T.faint, letterSpacing: .4 }}>COMPRAR</div>
                        <div style={{ fontSize: 16, fontWeight: 650, marginTop: 2 }}>
                          no fechamento de {dataLonga(refTs)}
                        </div>
                      </div>
                      <div style={{ color: T.faint, fontSize: 18, fontFamily: T.mono }}>→</div>
                      <div style={{ flex: "1 1 190px" }}>
                        <div style={{ fontSize: 11, color: T.faint, letterSpacing: .4 }}>VENDER</div>
                        <div style={{ fontSize: 16, fontWeight: 650, marginTop: 2 }}>
                          na abertura de {recs.vendaTs != null ? dataLonga(recs.vendaTs) : "o próximo pregão"}
                        </div>
                      </div>
                      <div style={{ textAlign: "right", flex: "0 0 auto" }}>
                        <div style={{ fontSize: 11, color: T.faint, letterSpacing: .4 }}>
                          {total > 0 ? "SEU TOTAL" : "ORDENS"}
                        </div>
                        <div style={{ fontFamily: T.mono, fontSize: 20, fontWeight: 700, color: total > 0 ? T.amber : T.text }}>
                          {total > 0 ? `R$ ${fmtBRL(total)}` : nOrdens}
                        </div>
                        <div style={{ fontSize: 10.5, color: T.faint, fontFamily: T.mono }}>
                          {carteirasSel.length === 1 ? "1 estratégia" : `${carteirasSel.length} estratégias`}
                          {total > 0 ? ` · ${nOrdens} ordens` : ""}
                        </div>
                      </div>
                    </div>

                    {estado === "passou" && (
                      <div style={{ fontSize: 12.5, color: T.dim, marginTop: 12, lineHeight: 1.6, paddingTop: 12, borderTop: `1px solid ${T.line}` }}>
                        Este é o pregão mais recente da base. O fechamento já aconteceu, então a ordem
                        não é mais executável — está aqui para você acompanhar o que a estratégia teria feito.
                        Para operar hoje de verdade, puxe a cotação ao vivo antes das 17h e a data vira a de hoje.
                      </div>
                    )}

                    {estado === "resolvida" && (
                      <div style={{ marginTop: 12, paddingTop: 12, borderTop: `1px solid ${T.line}` }}>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 22 }}>
                          {carteirasSel.filter((c) => c.resultado).map((c) => (
                            <div key={c.id}>
                              <div style={{ fontSize: 10, color: c.cor, letterSpacing: .4 }}>{c.nome.toUpperCase()}</div>
                              <div style={{ fontFamily: T.mono, fontSize: 18, fontWeight: 700, color: c.resultado.ret >= 0 ? T.up : T.down }}>
                                {fmtPct(c.resultado.ret, 3)}
                              </div>
                              <div style={{ fontSize: 10.5, color: T.faint, fontFamily: T.mono }}>
                                {c.resultado.acertos} de {c.resultado.total} acertaram
                              </div>
                            </div>
                          ))}
                        </div>
                        <div style={{ fontSize: 11.5, color: T.faint, marginTop: 10, lineHeight: 1.55 }}>
                          Operação já encerrada — a abertura de {dataLonga(recs.vendaTs)} está na base.
                          Resultado já líquido do custo de {numBR(feePct, 3)}%, supondo o mesmo
                          valor em cada papel da lista de cada estratégia.
                        </div>
                      </div>
                    )}

                    {estado === "aovivo" && (() => {
                      const mat = maturidadePregao();
                      if (!mat.aberto) return (
                        <div style={{ fontSize: 12.5, color: T.up, marginTop: 12, lineHeight: 1.6, paddingTop: 12, borderTop: `1px solid ${T.line}` }}>
                          Pregão encerrado. A faixa do dia está fechada e esta lista é a definitiva
                          para o leilão de hoje.
                        </div>
                      );
                      const m = mat.minutosParaLeilao;
                      const maduro = m <= 25;
                      const meio = m <= 90;
                      const cor = maduro ? T.up : meio ? T.amber : T.down;
                      const texto = maduro
                        ? "Faixa do dia praticamente formada. A lista abaixo é confiável — é a hora de decidir."
                        : meio
                          ? "Faixa do dia quase completa, mas ainda pode mexer. Vale reconferir mais perto do leilão."
                          : "Cedo demais. A máxima e a mínima de hoje ainda vão se formar, e são elas que definem o IBS e o range. Esta lista vai mudar.";
                      return (
                        <div style={{ marginTop: 12, paddingTop: 12, borderTop: `1px solid ${T.line}` }}>
                          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: T.faint, letterSpacing: .4, marginBottom: 6 }}>
                            <span>PREGÃO PERCORRIDO</span>
                            <span style={{ fontFamily: T.mono }}>
                              {Math.round(mat.pct * 100)}% · faltam {Math.floor(m / 60)}h{String(m % 60).padStart(2, "0")} para o leilão
                            </span>
                          </div>
                          <div style={{ height: 6, background: T.panelSoft, borderRadius: 4, overflow: "hidden" }}>
                            <div style={{ width: `${Math.round(mat.pct * 100)}%`, height: "100%", background: cor }} />
                          </div>
                          <div style={{ fontSize: 12.5, color: cor, marginTop: 9, lineHeight: 1.6 }}>{texto}</div>
                        </div>
                      );
                    })()}

                    {/* v35 — o termômetro aparece sempre: é ele que decide quantos
                        papéis o MIX leva hoje. */}
                    {(() => {
                      const amp = recs.mercado.amplitude;
                      const n = recs.mercado.papeisMix;
                      const queda = Number.isFinite(amp) && amp > cfg.limiar / 100;
                      return (
                        <div style={{ fontSize: 12.5, marginTop: 10, lineHeight: 1.55, color: queda ? T.up : T.dim }}>
                          <b>Termômetro:</b>{" "}
                          {Number.isFinite(amp) ? `${Math.round(amp * 100)}% dos papéis líquidos em queda` : "sem leitura do mercado"}
                          {" → "}MIX com <b>{n}</b> {n === 1 ? "papel" : "papéis"} hoje
                          {queda ? ` (mais de ${cfg.limiar}%: dia de queda)` : ` (até ${cfg.limiar}%: dia normal)`}.
                        </div>
                      );
                    })()}
                    {panico && (
                      <div style={{ fontSize: 12.5, color: T.down, marginTop: 10, lineHeight: 1.5 }}>
                        <b>Pânico de mercado</b> — {Math.round(recs.mercado.amplitude * 100)}% dos papéis
                        em queda. Historicamente a melhor noite do conjunto.
                      </div>
                    )}
                  </section>

                  {/* ===================================================================
                      v20 — QUAL ESTRATÉGIA SEGUIR
                      Antes esta aba montava só o MIX. Para seguir o Placar Geral era
                      preciso ir na aba ESTRATÉGIAS, ler a lista e montar a ordem na
                      mão. Agora a escolha é aqui, aceita mais de uma, e cada uma vira
                      um bloco de ordens com o seu próprio dinheiro.
                      =================================================================== */}
                  <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: "14px 16px" }}>
                    <div style={{ fontSize: 11, color: T.faint, letterSpacing: .6, marginBottom: 10 }}>
                      QUAIS ESTRATÉGIAS VOCÊ VAI SEGUIR
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      {CARTEIRAS_OPERAR.map((id) => {
                        const c = recs.carteiras[id];
                        if (!c) return null;
                        const on = estrOperar.includes(id);
                        return (
                          <span key={id} style={{
                            display: "inline-flex", alignItems: "center", gap: 7,
                            border: `1px solid ${on ? c.cor : T.line}`, borderRadius: 22,
                            background: on ? c.cor + "1E" : "transparent",
                            padding: "5px 11px 5px 10px",
                          }}>
                            <button onClick={() => alternarEstrOperar(id)}
                              aria-pressed={on}
                              style={{
                                display: "inline-flex", alignItems: "center", gap: 7,
                                background: "transparent", border: "none", padding: 0, cursor: "pointer",
                                color: on ? T.text : T.faint, fontFamily: T.sans, fontSize: 12.5,
                              }}>
                              <span style={{
                                width: 9, height: 9, borderRadius: "50%",
                                background: on ? c.cor : "transparent", border: `1px solid ${c.cor}`,
                              }} />
                              {c.nome}
                              <span style={{ fontFamily: T.mono, fontSize: 11, color: c.dormindo ? T.faint : (on ? c.cor : T.faint) }}>
                                {c.dormindo ? "dormindo" : `${c.itens.length}`}
                              </span>
                            </button>
                            <AjudaEstrategia id={c.guia} nomeExibido={c.nome} cor={c.cor} aoAbrirManual={abrirManual} />
                          </span>
                        );
                      })}
                    </div>
                    <div style={{ fontSize: 11.5, color: T.faint, marginTop: 11, lineHeight: 1.6 }}>
                      O número ao lado do nome é quantos papéis aquela estratégia aponta hoje. Marque
                      quantas quiser — cada uma vira um bloco separado abaixo, com o valor por papel
                      decidido de forma independente. A escolha fica salva para as próximas vezes.
                    </div>
                    {repetidos.length > 0 && (
                      <div style={{
                        marginTop: 11, paddingTop: 11, borderTop: `1px solid ${T.line}`,
                        fontSize: 12, color: T.amber, lineHeight: 1.6,
                      }}>
                        <b>Atenção à exposição dobrada:</b>{" "}
                        {repetidos.map(([a, cs]) => `${a} (${cs.map((c) => c.nome).join(" + ")})`).join(" · ")}.
                        {" "}Digitar valor nos dois blocos significa comprar o mesmo papel duas vezes.
                      </div>
                    )}
                  </section>

                  {/* ---- um bloco de ordens por estratégia escolhida ---- */}
                  {carteirasSel.map((c) => {
                    /* v24 — a intradiária tem cartão próprio: a pergunta dela não é
                       "quanto pôr em cada papel", é "ainda vale entrar agora". */
                    if (c.intraday)
                      return <BlocoIntradia key={c.id} c={c} aoVivo={aoVivo} abrirManual={abrirManual} />;
                    const tc = totalDe(c);
                    return (
                      <section key={c.id} style={{
                        background: T.panel, borderRadius: 10, padding: "14px 16px",
                        border: `1px solid ${T.line}`, borderLeft: `3px solid ${c.cor}`,
                      }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 10 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <span style={{ fontSize: 15, fontWeight: 650, color: c.cor }}>{c.nome}</span>
                            <AjudaEstrategia id={c.guia} nomeExibido={c.nome} cor={c.cor} aoAbrirManual={abrirManual} />
                            <span style={{ fontFamily: T.mono, fontSize: 11.5, color: T.faint }}>
                              {c.itens.length} {c.itens.length === 1 ? "papel" : "papéis"}
                            </span>
                          </div>
                          <div style={{ display: "flex", alignItems: "baseline", gap: 16 }}>
                            {c.resultado && (
                              <span style={{ fontFamily: T.mono, fontSize: 14, fontWeight: 700, color: c.resultado.ret >= 0 ? T.up : T.down }}>
                                {fmtPct(c.resultado.ret, 2)}
                              </span>
                            )}
                            {tc > 0 && (
                              <span style={{ fontFamily: T.mono, fontSize: 15, fontWeight: 700, color: T.amber }}>
                                R$ {fmtBRL(tc)}
                              </span>
                            )}
                          </div>
                        </div>
                        <div style={{ fontSize: 12, color: T.dim, marginTop: 5, lineHeight: 1.55 }}>{c.resumo}</div>

                        {/* v32 — o que ficou de fora por ter sido operado no pregão anterior */}
                        {c.semRepetir && (() => {
                          const sr = c.semRepetir;
                          const dia = sr.ontemTs != null ? dataLonga(sr.ontemTs) : "o pregão anterior";
                          return (
                            <div style={{
                              fontSize: 12, marginTop: 10, padding: "9px 11px", borderRadius: 8,
                              background: T.panelSoft, border: `1px solid ${c.cor}44`, lineHeight: 1.6,
                            }}>
                              {sr.ontem.length === 0 ? (
                                <span style={{ color: T.faint }}>
                                  Nada marcado em “acompanhar” em {dia} — nenhum papel bloqueado hoje.
                                </span>
                              ) : (
                                <>
                                  <span style={{ color: T.dim }}>Bloqueados por {dia} (acompanhar): </span>
                                  <b style={{ fontFamily: T.mono, color: T.text }}>{sr.ontem.join(" · ")}</b>
                                  <div style={{ marginTop: 4, color: sr.pulados.length ? c.cor : T.faint }}>
                                    {sr.pulados.length === 0
                                      ? "Nenhum deles estava na lista de hoje — a lista é a mesma do MIX."
                                      : <>Saíram da lista: {sr.pulados.map((p) => `${p.ativo} (${p.pos}º)`).join(" · ")}
                                          {" "}→ {sr.pulados.length === 1 ? "entrou o próximo da lista" : "entraram os próximos da lista"}.</>}
                                  </div>
                                </>
                              )}
                            </div>
                          );
                        })()}

                        {c.dormindo && (
                          <div style={{ fontSize: 12.5, color: T.faint, marginTop: 12, paddingTop: 12, borderTop: `1px solid ${T.line}`, lineHeight: 1.6 }}>
                            Dormindo hoje: o regime de mercado que esta estratégia exige não ocorreu.
                            Não operar por aqui é a recomendação dela — e faz parte do resultado.
                          </div>
                        )}

                        {!c.dormindo && c.itens.length === 0 && (
                          <div style={{ fontSize: 12.5, color: T.dim, marginTop: 12, paddingTop: 12, borderTop: `1px solid ${T.line}`, lineHeight: 1.6 }}>
                            Nenhum papel passou nos critérios desta estratégia hoje. Não operar
                            também é decisão.
                          </div>
                        )}

                        {c.itens.map((x, k) => cartaoOrdem(c, x, k))}
                      </section>
                    );
                  })}

                  {/* placar dos últimos pregões */}
                  <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: "12px 16px" }}>
                    <div onClick={() => setVerHistorico((v) => !v)}
                      style={{ cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span style={{ fontWeight: 650, fontSize: 14 }}>Acompanhamento dia a dia</span>
                      <span style={{ color: T.faint, fontFamily: T.mono, fontSize: 12 }}>{verHistorico ? "▾" : "▸"}</span>
                    </div>
                    {!verHistorico && (
                      <div style={{ fontSize: 11.5, color: T.faint, marginTop: 6 }}>
                        o que cada estratégia marcada teria feito nos últimos pregões, tenha você operado ou não
                      </div>
                    )}
                    {verHistorico && !histCarteiras && (
                      <div style={{ fontSize: 12.5, color: T.dim, marginTop: 12 }}>calculando…</div>
                    )}
                    {verHistorico && histCarteiras && (
                      <>
                        {carteirasSel.map((c) => {
                          const H = histCarteiras[c.id];
                          if (!H) return null;
                          return (
                            <div key={c.id} style={{ marginTop: 16, paddingTop: 14, borderTop: `1px solid ${T.line}` }}>
                              <div style={{ fontSize: 13, fontWeight: 650, color: c.cor }}>{c.nome}</div>
                              {H.resumo ? (
                                <div style={{ display: "flex", flexWrap: "wrap", gap: 18, margin: "10px 0 4px" }}>
                                  {[
                                    ["NOITES FECHADAS", String(H.resumo.n), T.text],
                                    ["MÉDIA/NOITE", fmtPct(H.resumo.media, 3), H.resumo.media >= 0 ? T.up : T.down],
                                    ["ACERTO", Math.round(H.resumo.acerto * 100) + "%", T.text],
                                    ["ACUMULADO", fmtPct(H.resumo.acumulado, 2), H.resumo.acumulado >= 0 ? T.up : T.down],
                                  ].map(([kk, v, cc]) => (
                                    <div key={kk}>
                                      <div style={{ fontSize: 10, color: T.faint, letterSpacing: .4 }}>{kk}</div>
                                      <div style={{ fontFamily: T.mono, fontSize: 16, fontWeight: 700, color: cc }}>{v}</div>
                                    </div>
                                  ))}
                                </div>
                              ) : (
                                <div style={{ fontSize: 12, color: T.faint, marginTop: 8 }}>
                                  Nenhuma noite fechada nesta janela — esta estratégia não operou nos últimos {histDias} pregões.
                                </div>
                              )}
                              {H.linhas.length > 0 && (
                                <div style={{ overflowX: "auto", marginTop: 8 }}>
                                  <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 12 }}>
                                    <thead>
                                      <tr style={{ color: T.faint, textAlign: "left" }}>
                                        {["compra", "venda", "papéis", "resultado"].map((h) => (
                                          <th key={h} style={{ padding: "6px 8px", fontWeight: 500, whiteSpace: "nowrap" }}>{h}</th>
                                        ))}
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {H.linhas.map((l) => (
                                        <tr key={l.compraTs} style={{ borderTop: `1px solid ${T.line}` }}>
                                          <td style={{ padding: "7px 8px", fontFamily: T.mono, whiteSpace: "nowrap" }}>{fmtDate(l.compraTs)}</td>
                                          <td style={{ padding: "7px 8px", fontFamily: T.mono, color: T.dim, whiteSpace: "nowrap" }}>
                                            {l.vendaTs ? fmtDate(l.vendaTs) : "—"}
                                          </td>
                                          <td style={{ padding: "7px 8px", fontFamily: T.mono, color: T.dim }}>{l.ativos.join(" ")}</td>
                                          <td style={{ padding: "7px 8px", fontFamily: T.mono, fontWeight: 700, whiteSpace: "nowrap",
                                            color: !l.resultado ? T.faint : l.resultado.ret >= 0 ? T.up : T.down }}>
                                            {l.resultado ? fmtPct(l.resultado.ret, 2) : "em aberto"}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              )}
                            </div>
                          );
                        })}
                        <div style={{ display: "flex", gap: 8, marginTop: 14, alignItems: "center", flexWrap: "wrap" }}>
                          <span style={{ fontSize: 11.5, color: T.faint }}>mostrar</span>
                          {[10, 20, 40, 60].map((n) => (
                            <button key={n} onClick={() => setHistDias(n)}
                              style={{ ...btnStyle, padding: "5px 11px", fontSize: 12,
                                borderColor: histDias === n ? T.amber : T.line,
                                color: histDias === n ? T.amber : T.dim }}>{n}</button>
                          ))}
                          <span style={{ fontSize: 11.5, color: T.faint }}>pregões</span>
                        </div>
                        <div style={{ fontSize: 11.5, color: T.faint, marginTop: 10, lineHeight: 1.55 }}>
                          Cada carteira é refeita com a informação de cada dia, sem olhar o futuro, com o
                          mesmo valor em cada papel. É o resultado que a estratégia teria dado —
                          não o que você de fato operou.
                        </div>
                      </>
                    )}
                  </section>

                  {/* ajuste rápido — v35: os números moram em CONFIGURAÇÕES */}
                  <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: "12px 16px" }}>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
                      <span style={{ fontSize: 12.5, color: T.dim, lineHeight: 1.6, flex: "1 1 320px" }}>
                        MIX com <b style={{ color: T.text }}>{cfg.queda}</b> papéis em dia de queda
                        (mais de {cfg.limiar}% dos líquidos) e <b style={{ color: T.text }}>{cfg.normal}</b> nos
                        demais · <b style={{ color: T.text }}>{estTopN}</b> papéis por estratégia
                      </span>
                      <button onClick={() => setGrupoTab("config")} style={{ ...btnStyle }}>⚙ mudar em CONFIGURAÇÕES</button>
                      <button onClick={() => setAportes({})} style={{ ...btnStyle }}>voltar tudo para R$ {fmtBRL(APORTE_PADRAO)}</button>
                      <button onClick={() => setTab("estrategias")} style={{ ...btnStyle }}>ver o porquê →</button>
                    </div>
                    <div style={{ fontSize: 11.5, color: T.amber, marginTop: 10, lineHeight: 1.55 }}>
                      Por que o termômetro: depois de dia de queda do mercado, os cinco primeiros do MIX costumam
                      pagar bem; depois de dia de alta, só o primeiro. No backtest de 810 noites (jun/2023 a
                      set/2026), sem repetir papel, líquido da taxa, com R$ 10 mil por papel: sempre 3 papéis
                      rendeu 0,159% por noite, R$ 47 por noite e tombo máximo de −10,5%; com o termômetro
                      (5 em dia de queda, 3 nos outros), 0,162%, R$ 70 por noite e tombo de −8,0%.
                    </div>
                    <div style={{ fontSize: 11.5, color: T.faint, marginTop: 10, lineHeight: 1.55 }}>
                      "Papéis por estratégia" é o mesmo número usado na aba ESTRATÉGIAS e no COMPARAR —
                      o que você segue e o que você mede precisam ser a mesma coisa. O acumulado supõe o
                      mesmo valor em cada papel da lista. Cada papel começa com R$ {fmtBRL(APORTE_PADRAO)};
                      para mudar, digite no campo do papel e o app converte em ações, sempre em lotes de 100.
                      Ao marcar ★ acompanhar, valor e quantidade seguem para RESULTADOS.
                    </div>
                  </section>
                </>
              );
            })()}
          </div>
        )}

        {/* ============== v14: ESTRATÉGIAS ============== */}
        {ds && tab === "estrategias" && (
          <div style={{ display: "grid", gap: 16 }}>

            {!indPack && (
              <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: 16, fontSize: 13, color: T.dim }}>
                Base pequena demais para os indicadores. São necessários pelo menos 150 pregões
                (o histórico de gap usa janela de 120). Carregue a base completa e volte aqui.
              </section>
            )}

            {indPack && (
              <>
                {/* ---- termômetro do mercado ---- */}
                <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: "14px 16px" }}>
                  <div style={{ fontWeight: 650, fontSize: 14, marginBottom: 10 }}>
                    Termômetro do pregão de {refDate ? fmtDate(refTs) : "—"}
                  </div>
                  {recs?.erro && <div style={{ fontSize: 12.5, color: T.faint }}>{recs.erro}</div>}
                  {recs && !recs.erro && (() => {
                    const amp = recs.mercado.amplitude;
                    const panico = amp > 0.60;
                    return (
                      <>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 22, alignItems: "baseline" }}>
                          <div>
                            <div style={{ fontSize: 11, color: T.faint, letterSpacing: .4 }}>PAPÉIS EM QUEDA</div>
                            <div style={{ fontFamily: T.mono, fontSize: 22, fontWeight: 700, color: panico ? T.down : T.text }}>
                              {Number.isFinite(amp) ? Math.round(amp * 100) + "%" : "—"}
                            </div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: T.faint, letterSpacing: .4 }}>MÉDIA DO MERCADO</div>
                            <div style={{ fontFamily: T.mono, fontSize: 22, fontWeight: 700, color: recs.mercado.retMercado >= 0 ? T.up : T.down }}>
                              {Number.isFinite(recs.mercado.retMercado) ? fmtPct(recs.mercado.retMercado, 2) : "—"}
                            </div>
                          </div>
                          <div>
                            <div style={{ fontSize: 11, color: T.faint, letterSpacing: .4 }}>ATIVOS NO FILTRO</div>
                            <div style={{ fontFamily: T.mono, fontSize: 22, fontWeight: 700 }}>{recs.mercado.nElegiveis}</div>
                          </div>
                        </div>
                        <div style={{ height: 8, background: T.panelSoft, borderRadius: 4, marginTop: 12, overflow: "hidden" }}>
                          <div style={{ width: `${Math.min(100, (amp || 0) * 100)}%`, height: "100%", background: panico ? T.down : T.amber }} />
                        </div>
                        <div style={{ fontSize: 12, color: panico ? T.down : T.dim, marginTop: 8, lineHeight: 1.55 }}>
                          {panico
                            ? "Queda generalizada. Historicamente a melhor noite para comprar reversão — a estratégia Pânico de Mercado está ativa."
                            : "Pregão sem pânico. A estratégia Pânico de Mercado fica dormindo hoje; as demais operam normalmente."}
                        </div>
                        {/* v35 — o mesmo termômetro decide o tamanho do MIX */}
                        <div style={{ fontSize: 12, color: T.dim, marginTop: 6, lineHeight: 1.55 }}>
                          MIX hoje: <b style={{ color: T.text }}>{recs.mercado.papeisMix}</b> papéis —{" "}
                          {cfg.queda} quando mais de {cfg.limiar}% dos líquidos caem, {cfg.normal} nos outros dias.
                        </div>
                      </>
                    );
                  })()}
                </section>

                {/* ---- controles ---- */}
                <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: "14px 16px" }}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 18, alignItems: "flex-end" }}>
                    <CamposPeriodo de={btIni} ate={btFim} onDe={setBtIni} onAte={setBtFim} dates={ds.dates} />
                    {/* v35 — preço mínimo e papéis por estratégia estão em CONFIGURAÇÕES */}
                    <div style={{ fontSize: 11.5, color: T.faint, lineHeight: 1.6, alignSelf: "center" }}>
                      preço mínimo R$ {numBR(estPrecoMin, 2)} · {estTopN} papéis por estratégia —{" "}
                      <button onClick={() => setGrupoTab("config")}
                        style={{ background: "none", border: "none", padding: 0, color: T.amber, cursor: "pointer", fontSize: 11.5, textDecoration: "underline" }}>
                        CONFIGURAÇÕES
                      </button>
                    </div>
                    <button disabled={estRodando || btIni == null || btFim == null}
                      onClick={() => {
                        setEstRodando(true);
                        setTimeout(() => {
                          try {
                            /* v25 — De e Até já são pregões (noites compradas entre os dois) */
                            /* v31 — roda a base inteira; o De/Até vira recorte de
                               exibição (estResVista), como no COMPARAR. */
                            setEstRes(backtestEstrategias(indPack, {
                              minVolMM: minVolMM, precoMin: estPrecoMin, topN: estTopN,
                              tsIni: ds.dates[0], tsFim: ds.dates[ds.dates.length - 1],
                              termometro, minNoites: 1,
                            }));
                          } finally { setEstRodando(false); }
                        }, 30);
                      }}
                      style={{ ...btnStyle, borderColor: T.amber, color: T.amber, opacity: estRodando ? .5 : 1 }}>
                      {estRodando ? "calculando…" : "RODAR BACKTEST"}
                    </button>
                  </div>
                  <div style={{ fontSize: 11.5, color: T.faint, marginTop: 10, lineHeight: 1.6 }}>
                    Período compartilhado com a aba COMPARAR — mudar aqui também muda lá, e vice-versa.
                    <b style={{ color: T.dim }}> Mudar De/Até não pede backtest novo:</b> a rodada cobre a
                    base inteira e o período só recorta os números mostrados. O botão é para quando muda
                    algo em CONFIGURAÇÕES (preço mínimo, papéis por estratégia, termômetro, piso ou taxa).
                    O piso de liquidez (R$ {fmtBRL(minVolMM)} MM de volume médio em 20 pregões, com os
                    10% de pregões de maior volume descartados) e o
                    impacto máximo valem para o app inteiro: nenhuma estratégia considera papel abaixo
                    do piso, em nenhum pregão do backtest.
                    O backtest percorre o período escolhido, refazendo o ranking a cada pregão com
                    a informação que existia naquele dia. Compra no fechamento, vende na abertura seguinte,
                    peso igual entre os papéis, custo de {numBR(feePct, 3)}% por operação.
                    Splits e grupamentos são descartados automaticamente.
                  </div>
                </section>

                {/* ---- consenso ---- */}
                {recs && !recs.erro && (recs.consenso.cruzado.length > 0 || recs.consenso.intenso.length > 0) && (() => {
                  const stC = estResVista?.consenso;
                  const cartao = (c, forte) => {
                    const teto = (c.dados.volMed * maxImpact) / 100;
                    const bruto = c.dados.fech > 0 ? teto / c.dados.fech : 0;
                    const lote = Math.floor(bruto / 100) * 100;
                    const qtd = lote >= 100 ? lote : Math.floor(bruto);
                    return (
                      <div key={c.ativo} style={{ padding: "10px 0", borderTop: `1px solid ${T.line}` }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
                          <span style={{ fontFamily: T.mono, fontSize: 15, fontWeight: 700, cursor: "pointer" }}
                            onClick={() => { setTickerSel(c.ativo); setTab("base"); }}>{c.ativo}</span>
                          <span style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                            {c.em.map((e) => (
                              <span key={e.id} style={{
                                fontSize: 10.5, fontFamily: T.mono, padding: "2px 7px", borderRadius: 20,
                                border: `1px solid ${e.cor}66`, color: e.cor,
                              }}>{e.nome}</span>
                            ))}
                          </span>
                        </div>
                        <div style={{ fontSize: 12.5, color: T.dim, marginTop: 6, lineHeight: 1.5 }}>
                          R$ {numBR(c.dados.fech)} · fechou a {Math.round((c.dados.ibs ?? 0) * 100)}% do fundo do dia ·
                          RSI {c.dados.rsi14 != null ? Math.round(c.dados.rsi14) : "—"} ·
                          abriu em alta {Math.round((c.dados.ovWin120 ?? 0) * 100)}% das últimas 120 noites
                        </div>
                        {qtd > 0 && (
                          <div style={{ fontSize: 12.5, color: forte ? T.up : T.dim, marginTop: 5 }}>
                            Comprar <b>{fmtBRL(qtd)}</b> ações · R$ {fmtBRL(qtd * c.dados.fech)}
                          </div>
                        )}
                      </div>
                    );
                  };
                  return (
                    <>
                      <section style={{ background: T.panel, border: `1px solid ${T.amber}66`, borderRadius: 10, padding: "14px 16px" }}>
                        <div style={{ fontWeight: 650, fontSize: 14 }}>Confirmação cruzada</div>
                        <div style={{ fontSize: 12, color: T.dim, marginTop: 6, marginBottom: 4, lineHeight: 1.6 }}>
                          Papéis apontados ao mesmo tempo por uma estratégia de <b style={{ color: T.text }}>reversão</b> (apanhou
                          hoje) e uma de <b style={{ color: T.text }}>persistência</b> (costuma abrir em alta). São dois motivos
                          independentes olhando para o mesmo papel — o sinal mais forte que o app produz.
                        </div>
                        {stC && !stC.erro && (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 16, margin: "12px 0 4px", paddingTop: 10, borderTop: `1px solid ${T.line}` }}>
                            {[
                              ["MÉDIA/NOITE", fmtPct(stC.media, 3), stC.media >= 0 ? T.up : T.down],
                              ["ACERTO", Math.round(stC.acerto * 100) + "%", T.text],
                              ["ACUMULADO", fmtPct(stC.total, 1), T.up],
                              ["PIOR QUEDA", fmtPct(stC.mdd, 1), T.down],
                              ["OPERA", Math.round(stC.cobertura * 100) + "% dos dias", T.faint],
                            ].map(([k, v, cor]) => (
                              <div key={k}>
                                <div style={{ fontSize: 10, color: T.faint, letterSpacing: .4 }}>{k}</div>
                                <div style={{ fontFamily: T.mono, fontSize: 15, fontWeight: 700, color: cor }}>{v}</div>
                              </div>
                            ))}
                          </div>
                        )}
                        {recs.consenso.cruzado.length === 0 ? (
                          <div style={{ fontSize: 12.5, color: T.faint, marginTop: 10, paddingTop: 10, borderTop: `1px solid ${T.line}` }}>
                            Nenhuma confirmação cruzada hoje. As duas famílias estão olhando para papéis
                            diferentes — não há o sinal de maior convicção nesta noite.
                          </div>
                        ) : recs.consenso.cruzado.slice(0, 8).map((c) => cartao(c, true))}
                      </section>

                      {recs.consenso.intenso.length > 0 && (
                        <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: "14px 16px" }}>
                          <div style={{ fontWeight: 650, fontSize: 14 }}>Sinal intenso (mesma família)</div>
                          <div style={{ fontSize: 12, color: T.dim, marginTop: 6, lineHeight: 1.6 }}>
                            Aqui várias estratégias concordam, mas <b style={{ color: T.text }}>pelo mesmo motivo</b>.
                            Não é confirmação independente: é o mesmo sinal em grau mais extremo. No histórico,
                            o papel apontado pelas 4 estratégias de reversão fechou com IBS médio de 0,03 contra
                            0,20 do apontado por só uma. Vale como medida de intensidade, não de convicção.
                          </div>
                          {recs.consenso.intenso.slice(0, 6).map((c) => cartao(c, false))}
                        </section>
                      )}
                    </>
                  );
                })()}

                {/* ---- cards das estratégias ---- */}
                {recs && !recs.erro && recs.listas.map((L) => {
                  const st = estResVista?.[L.est.id];
                  const aberta = estAberta === L.est.id;
                  return (
                    <section key={L.est.id} style={{
                      background: T.panel, border: `1px solid ${aberta ? L.est.cor + "66" : T.line}`,
                      borderRadius: 10, padding: "14px 16px",
                    }}>
                      <div onClick={() => setEstAberta(aberta ? null : L.est.id)}
                        style={{ cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <span style={{ width: 9, height: 9, borderRadius: 9, background: L.est.cor, flexShrink: 0 }} />
                            <span style={{ fontWeight: 650, fontSize: 14.5 }}>{L.est.nome}</span>
                          </div>
                          <div style={{ fontSize: 12, color: T.dim, marginTop: 4 }}>{L.est.resumo}</div>
                          <div style={{ display: "flex", gap: 6, marginTop: 7, flexWrap: "wrap" }}>
                            <span style={{
                              fontSize: 10, fontFamily: T.mono, padding: "2px 7px", borderRadius: 20,
                              border: `1px solid ${T.line}`, color: T.faint,
                            }}>{L.est.familia === "REV" ? "REVERSÃO" : L.est.familia === "PER" ? "PERSISTÊNCIA" : "MISTA"}</span>
                            <span style={{
                              fontSize: 10, fontFamily: T.mono, padding: "2px 7px", borderRadius: 20,
                              border: `1px solid ${L.est.frescor === "vivo" ? T.down : T.up}55`,
                              color: L.est.frescor === "vivo" ? T.down : T.up,
                            }}>
                              {L.est.frescor === "vivo" ? "PERDE FORÇA COM 1 DIA DE ATRASO" : "AGUENTA 1 DIA DE ATRASO"}
                            </span>
                          </div>
                        </div>
                        <span style={{ color: T.faint, fontFamily: T.mono, fontSize: 12 }}>{aberta ? "▾" : "▸"}</span>
                      </div>

                      {/* placar histórico */}
                      {st && !st.erro && (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 16, marginTop: 12, paddingTop: 12, borderTop: `1px solid ${T.line}` }}>
                          {[
                            ["MÉDIA/NOITE", fmtPct(st.media, 3), st.media >= 0 ? T.up : T.down],
                            ["ACERTO", Math.round(st.acerto * 100) + "%", T.text],
                            ["ACUMULADO", fmtPct(st.total, 1), st.total >= 0 ? T.up : T.down],
                            ["PIOR NOITE", fmtPct(st.mdd, 1), T.down],
                            ["SHARPE", st.sharpe != null ? numBR(st.sharpe, 2) : "—", T.text],
                            ["NOITES", String(st.n), T.faint],
                            ["OPERA", Math.round(st.cobertura * 100) + "% dos dias", T.faint],
                          ].map(([k, v, cor]) => (
                            <div key={k}>
                              <div style={{ fontSize: 10, color: T.faint, letterSpacing: .4 }}>{k}</div>
                              <div style={{ fontFamily: T.mono, fontSize: 15, fontWeight: 700, color: cor }}>{v}</div>
                            </div>
                          ))}
                        </div>
                      )}
                      {st && !st.erro && st.n < 20 && (
                        <div style={{ fontSize: 11.5, color: T.amber, marginTop: 8 }}>
                          Amostra curta: {st.n} {st.n === 1 ? "noite" : "noites"} no período — uma noite decide o placar.
                        </div>
                      )}
                      {st?.erro && (
                        <div style={{ fontSize: 12, color: T.faint, marginTop: 10 }}>{st.erro}</div>
                      )}
                      {!estResVista && (
                        <div style={{ fontSize: 11.5, color: T.faint, marginTop: 10, fontStyle: "italic" }}>
                          Rode o backtest acima para ver o histórico desta estratégia.
                        </div>
                      )}

                      {aberta && (
                        <div style={{ marginTop: 12, paddingTop: 12, borderTop: `1px solid ${T.line}` }}>
                          <div style={{ fontSize: 12.5, color: T.dim, lineHeight: 1.6, marginBottom: 10 }}>
                            {L.est.explica}
                          </div>
                          <div style={{
                            fontSize: 11.5, lineHeight: 1.6, marginBottom: 12, padding: "9px 11px",
                            background: T.panelSoft, borderRadius: 7,
                            color: L.est.frescor === "vivo" ? T.down : T.dim,
                          }}>
                            {L.est.frescor === "vivo"
                              ? `Sinal perecível. Ele é calculado normalmente com o COTAHIST — o que você vê aqui em dia sem cotação ao vivo é a ordem correta para aquele pregão. O problema é agir: comprar um dia depois faz o ganho médio cair ${numBR(L.est.perdaAtraso, 3)} ponto percentual por noite.`
                              : `Sinal durável. Baseia-se no hábito do papel, não no estado de hoje: comprar um dia depois custa só ${numBR(L.est.perdaAtraso, 3)} pp por noite. Esta dá para montar com o COTAHIST das 20h sem prejuízo relevante.`}
                          </div>

                          {L.dormindo && (
                            <div style={{ fontSize: 12.5, color: T.faint, lineHeight: 1.55 }}>
                              Dormindo hoje: o regime de mercado exigido por esta estratégia não ocorreu.
                              Não operar por aqui é a recomendação — e faz parte do resultado dela.
                            </div>
                          )}

                          {!L.dormindo && L.itens.length === 0 && (
                            <div style={{ fontSize: 12.5, color: T.faint }}>
                              Nenhum papel passou nos critérios em {refDate ? fmtDate(refTs) : "—"}.
                            </div>
                          )}

                          {L.itens.map((it, k) => {
                            const teto = (it.volMed * maxImpact) / 100;
                            const bruto = it.fech > 0 ? teto / it.fech : 0;
                            const lote = Math.floor(bruto / 100) * 100;
                            const qtd = lote >= 100 ? lote : Math.floor(bruto);
                            return (
                              <div key={it.ativo} style={{ padding: "10px 0", borderTop: `1px solid ${T.line}` }}>
                                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10 }}>
                                  <span style={{ fontFamily: T.mono, fontSize: 14, fontWeight: 700, cursor: "pointer" }}
                                    onClick={() => { setTickerSel(it.ativo); setTab("base"); }}>
                                    <span style={{ color: T.faint, marginRight: 7 }}>{k + 1}</span>{it.ativo}
                                  </span>
                                  <span style={{ fontFamily: T.mono, fontSize: 12, color: T.faint }}>
                                    placar {Math.round(it.placar * 100)} · R$ {numBR(it.fech)}
                                  </span>
                                </div>
                                <div style={{ fontSize: 12, color: T.dim, marginTop: 5, lineHeight: 1.55 }}>
                                  {it.varDia != null && <>dia <b style={{ color: it.varDia >= 0 ? T.up : T.down }}>{fmtPct(it.varDia, 1)}</b> · </>}
                                  fechou a {Math.round((it.ibs ?? 0) * 100)}% do fundo ·
                                  RSI {it.rsi14 != null ? Math.round(it.rsi14) : "—"} ·
                                  range 60d {it.pos60 != null ? Math.round(it.pos60 * 100) + "%" : "—"} ·
                                  gap+ em {Math.round((it.ovWin120 ?? 0) * 100)}% das noites
                                </div>
                                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                                  {qtd > 0 ? (
                                    <div style={{ fontSize: 12.5, color: T.up, marginTop: 5 }}>
                                      Comprar <b>{fmtBRL(qtd)}</b> ações · R$ {fmtBRL(qtd * it.fech)}
                                      <span style={{ color: T.faint, fontSize: 11, marginLeft: 6 }}>
                                        ({maxImpact.toLocaleString("pt-BR")}% do volume médio)
                                      </span>
                                    </div>
                                  ) : (
                                    <div style={{ fontSize: 12, color: T.faint, marginTop: 5 }}>
                                      Volume não comporta nem 1 ação nesse limite de impacto.
                                    </div>
                                  )}
                                  {(() => {
                                    const enviado = acompItens.some((a) => a.ticker === it.ativo && a.estrategiaId === L.est.id && a.dataEnvio === refTs);
                                    return (
                                      <button
                                        onClick={() => enviarAcompanhamento(it.ativo, L.est.id, L.est.nome, it.fech, refTs)}
                                        title={precoAindaProvisorio(refTs)
                                  ? "Vai para RESULTADOS com o preço de agora, marcado como provisório. O COTAHIST corrige sozinho à noite."
                                  : "Vai para RESULTADOS com o fechamento oficial da B3."}
                                        style={{
                                          ...btnStyle, padding: "4px 9px", fontSize: 10.5, marginTop: 5,
                                          color: enviado ? T.up : T.faint, borderColor: enviado ? T.up : T.line,
                                        }}>
                                        {enviado ? "✓ acompanhando" : "★ acompanhar"}
                                      </button>
                                    );
                                  })()}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </section>
                  );
                })}

                {/* ---- correlação ---- */}
                {estResVista?.__correl && (
                  <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: "14px 16px" }}>
                    <div onClick={() => setVerCorrel((v) => !v)}
                      style={{ fontWeight: 650, fontSize: 14, cursor: "pointer", display: "flex", justifyContent: "space-between" }}>
                      <span>Quais estratégias realmente diversificam</span>
                      <span style={{ color: T.faint, fontFamily: T.mono, fontSize: 12 }}>{verCorrel ? "▾" : "▸"}</span>
                    </div>
                    {!verCorrel && (
                      <div style={{ fontSize: 11.5, color: T.faint, marginTop: 6 }}>
                        correlação noite a noite entre as 7 · quanto menor, mais independente
                      </div>
                    )}
                    {verCorrel && (() => {
                      const ids = ESTRATEGIAS.map((e) => e.id).filter((id) => estResVista[id] && !estResVista[id].erro);
                      return (
                        <div style={{ overflowX: "auto", marginTop: 12 }}>
                          <table style={{ borderCollapse: "collapse", fontFamily: T.mono, fontSize: 11.5 }}>
                            <thead>
                              <tr>
                                <th style={{ padding: "5px 8px" }} />
                                {ids.map((b) => (
                                  <th key={b} style={{ padding: "5px 8px", color: T.faint, fontWeight: 500 }}>
                                    {ESTRATEGIAS.find((e) => e.id === b).nome.split(" ")[0]}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {ids.map((a) => (
                                <tr key={a}>
                                  <td style={{ padding: "5px 8px", color: T.dim, whiteSpace: "nowrap" }}>
                                    {ESTRATEGIAS.find((e) => e.id === a).nome}
                                  </td>
                                  {ids.map((b) => {
                                    const v = estResVista.__correl[a]?.[b];
                                    const q = v == null ? 0 : Math.abs(v);
                                    return (
                                      <td key={b} style={{
                                        padding: "5px 8px", textAlign: "center",
                                        background: a === b ? "transparent" : `rgba(255,183,3,${(q * 0.30).toFixed(2)})`,
                                        color: a === b ? T.faint : T.text,
                                      }}>{v == null ? "—" : numBR(v, 2)}</td>
                                    );
                                  })}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          <div style={{ fontSize: 11.5, color: T.faint, marginTop: 10, lineHeight: 1.6 }}>
                            Isto mede a <b style={{ color: T.text }}>carteira</b>, não o papel: pares abaixo de 0,60
                            produzem curvas de resultado diferentes e valem rodar juntos; acima de 0,85 você
                            estaria dobrando a mesma aposta e pagando corretagem por isso.
                            Não confunda com o painel de consenso lá em cima — duas estratégias podem ter
                            correlação alta de carteira e ainda assim discordar sobre qual papel comprar hoje.
                            Quando elas concordam, o papel é um caso extremo do mesmo sinal.
                          </div>
                        </div>
                      );
                    })()}
                  </section>
                )}
              </>
            )}
          </div>
        )}

        {/* ============================================================
            v18 — AUDITORIA DAS NOITES DESCARTADAS

            O app agora joga fora automaticamente as noites contaminadas por
            evento societário. Fazer isso em silêncio seria trocar um problema
            invisível por outro: dado sumindo da conta sem o Thiago saber. A
            lista fica aqui, com preço, quantidade e volume dos dois pregões,
            que é a evidência necessária para conferir cada caso.
            ============================================================ */}
        {ds && tab === "base" && ds.eventos.length > 0 && (
          <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, overflow: "hidden", marginBottom: 20 }}>
            <div style={{ padding: "14px 18px", borderBottom: `1px solid ${T.line}`, background: T.panelSoft }}>
              <div style={{ fontWeight: 650, fontSize: 14 }}>
                Noites descartadas por evento societário{" "}
                <span style={{ fontFamily: T.mono, fontSize: 11.5, color: T.amber }}>{ds.eventos.length}</span>
              </div>
              <div style={{ fontSize: 11.5, color: T.faint, lineHeight: 1.6, marginTop: 5, maxWidth: 900 }}>
                O COTAHIST traz o preço como negociado: ele não ajusta grupamento,
                desdobramento, bonificação nem cisão. MGLU3 grupou 1:10 em 27/05/2024 e o
                gap mecânico de +872% entrava no resultado como lucro. Regra: gap acima de{" "}
                {fmtPct(LIMITE_GAP, 0)} — ou acima de {fmtPct(LIMITE_GAP_COM_NIVEL, 0)} com
                deslocamento do patamar de preço — não entra na conta daquele ativo naquela
                noite. Vale nos dois sentidos: separar evento de queda real olhando só preço e
                volume não é possível (AMER3 em 12/01/2023 caiu 77% de verdade e tem a mesma
                assinatura de um desdobramento 1:4), e um dia de ±80% num teste de 900 noites
                inutiliza a estatística de qualquer forma. Os preços na base seguem crus.
              </div>
            </div>
            <div style={{ maxHeight: 320, overflow: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: T.mono, fontSize: 11.5 }}>
                <thead>
                  <tr style={{ color: T.faint, fontSize: 10, letterSpacing: 1, position: "sticky", top: 0, background: T.panel }}>
                    {["ATIVO", "NOITE", "FECH. ANT.", "ABERTURA", "PREÇO ×", "QTDE ×", "R$ VOL ×", "GAP DESCARTADO"].map((h, i) => (
                      <th key={h} style={{ textAlign: i < 2 ? "left" : "right", padding: "7px 10px", borderBottom: `1px solid ${T.line}`, whiteSpace: "nowrap" }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {ds.eventos.map((e, i) => {
                    const rq = e.qtdAnt > 0 && e.qtd != null ? e.qtd / e.qtdAnt : null;
                    const rv = e.volAnt > 0 && e.vol != null ? e.vol / e.volAnt : null;
                    return (
                      <tr key={e.ativo + e.ts + i} className="rowhover">
                        <td style={{ padding: "6px 10px", color: T.amber, fontWeight: 700 }}>{e.ativo}</td>
                        <td style={{ padding: "6px 10px", color: T.dim }}>{fmtDate(e.ts)}</td>
                        <td style={{ padding: "6px 10px", textAlign: "right", color: T.dim }}>{numBR(e.fechAnt)}</td>
                        <td style={{ padding: "6px 10px", textAlign: "right", color: T.dim }}>{numBR(e.abertura)}</td>
                        <td style={{ padding: "6px 10px", textAlign: "right", color: T.text }}>{numBR(e.razaoPreco, 3)}</td>
                        <td style={{ padding: "6px 10px", textAlign: "right", color: T.faint }}>{rq == null ? "—" : numBR(rq, 3)}</td>
                        <td style={{ padding: "6px 10px", textAlign: "right", color: T.faint }}>{rv == null ? "—" : numBR(rv, 2)}</td>
                        <td style={{ padding: "6px 10px", textAlign: "right", color: e.gap >= 0 ? T.up : T.down }}>{fmtPct(e.gap, 1)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {ds && tab === "base" && (
          <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, overflow: "hidden" }}>
            <div style={{
              padding: "14px 18px", borderBottom: `1px solid ${T.line}`,
              display: "flex", flexWrap: "wrap", gap: 22, alignItems: "center",
              fontFamily: T.mono, fontSize: 12, color: T.dim, background: T.panelSoft,
            }}>
              <span style={{ fontSize: 10.5, letterSpacing: 1.4, textTransform: "uppercase", color: T.faint }}>
                Origem dos dados
              </span>
              <span>histórico: <b style={{ color: T.text }}>COTAHIST / B3</b>
                {baseMeta?.geradoEm ? ` · coletado em ${new Date(baseMeta.geradoEm).toLocaleString("pt-BR")}` : ""}
              </span>
              <span>dia em andamento: <b style={{ color: T.text }}>cotação ao vivo</b>
                {aoVivo?.consultadoEm ? ` · ${new Date(aoVivo.consultadoEm).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo" })}` : " · não consultada"}
              </span>
              <span style={{ flex: 1 }} />
              <span style={{ color: T.faint }}>o COTAHIST sobrescreve o histórico a cada sincronização</span>
            </div>
            <div style={{ padding: "14px 18px", borderBottom: `1px solid ${T.line}`, display: "flex", flexWrap: "wrap", gap: 14, alignItems: "center" }}>
              <Field label="Ativo">
                <select value={tickerSel ?? ""} onChange={(e) => setTickerSel(e.target.value)} style={{ ...inputStyle, minWidth: 120 }}>
                  {tickers.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </Field>
              {tickerRows.length > 0 && (() => {
                const overs = tickerRows.filter((r) => r.over != null).map((r) => r.over);
                const mean = overs.reduce((s, v) => s + v, 0) / (overs.length || 1);
                const win = overs.filter((v) => v > 0).length / (overs.length || 1);
                const volMed = tickerRows.reduce((s, r) => s + r.vol, 0) / tickerRows.length;
                return (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 18, fontFamily: T.mono, fontSize: 12, color: T.dim }}>
                    <span>{tickerRows.length} pregões</span>
                    <span>{fmtDate(tickerRows[tickerRows.length - 1].ts)} → <b style={{ color: T.text }}>{fmtDate(tickerRows[0].ts)}</b></span>
                    <span>over médio: <b style={{ color: mean >= 0 ? T.up : T.down }}>{fmtPct(mean, 3)}</b></span>
                    <span>win: {fmtPct(win, 0)}</span>
                    <span>vol médio: R$ {fmtBRL(volMed / 1e6)}MM</span>
                  </div>
                );
              })()}
            </div>
            <div style={{ overflowX: "auto", maxHeight: "70vh", overflowY: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: T.mono, fontSize: 12.5 }}>
                <thead>
                  <tr style={{ color: T.faint, fontSize: 10.5, letterSpacing: 1, position: "sticky", top: 0, background: T.panel }}>
                    {["DATA", "ABERTURA", "MÁXIMA", "MÍNIMA", "FECHAMENTO", "VOLUME (R$)", "QTD", "OVER (na abertura)"].map((h, i) => (
                      <th key={h} style={{
                        textAlign: i === 0 ? "left" : "right", padding: "9px 12px",
                        borderBottom: `1px solid ${T.line}`, whiteSpace: "nowrap",
                      }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {tickerRows.map((r) => (
                    <tr key={r.ts} className="rowhover">
                      <td style={{ padding: "7px 12px", color: T.dim }}>{fmtDate(r.ts)}</td>
                      <td style={{ padding: "7px 12px", textAlign: "right" }}>{numBR(r.abertura)}</td>
                      <td style={{ padding: "7px 12px", textAlign: "right", color: T.dim }}>{numBR(r.maxima)}</td>
                      <td style={{ padding: "7px 12px", textAlign: "right", color: T.dim }}>{numBR(r.minima)}</td>
                      <td style={{ padding: "7px 12px", textAlign: "right" }}>{numBR(r.fech)}</td>
                      <td style={{ padding: "7px 12px", textAlign: "right", color: T.dim }}>{fmtBRL(r.vol)}</td>
                      <td style={{ padding: "7px 12px", textAlign: "right", color: T.faint }}>{r.qtd != null ? fmtBRL(r.qtd) : "—"}</td>
                      <td style={{ padding: "7px 12px", textAlign: "right", color: r.over == null ? T.faint : r.over >= 0 ? T.up : T.down }}>
                        {r.over == null ? "—" : fmtPct(r.over, 2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
        {/* ======================= ABA RESULTADOS ======================= */}
        {ds && tab === "acompanhar" && (() => {
          const pendentes = acompItens.filter((it) => !it.grupoId);
          const porGrupo = (gid) => acompItens.filter((it) => it.grupoId === gid);
          const loteDe = (tk) => lotes[tk] ?? LOTE_PADRAO;
          const conta = (it) => contaItem(it, feePct, loteDe(it.ticker));

          /* v33 — VALOR e AÇÕES amarrados. Mexeu no valor → as ações são
             recalculadas (para baixo, em lote cheio). Mexeu nas ações → o valor
             vira ações × preço de entrada. Ao sair do campo de ações, o número
             é levado ao múltiplo do lote mais próximo. */
          const mudarValor = (it, v) => {
            const num = v === "" ? null : Math.max(0, +v);
            const q = num > 0 ? acoesDoValor(num, it.precoEntrada, loteDe(it.ticker)) : null;
            atualizarItemAcomp(it.id, { valorInvestido: num, qtd: num > 0 ? (q ?? null) : null });
          };
          const mudarQtd = (it, v) => {
            const q = v === "" ? null : Math.max(0, Math.floor(+v || 0));
            const preco = it.precoEntrada;
            atualizarItemAcomp(it.id, {
              qtd: q,
              valorInvestido: q > 0 && preco > 0 ? +(q * preco).toFixed(2) : null,
            });
          };
          const fecharQtd = (it) => {
            const tam = loteDe(it.ticker);
            if (!(it.qtd > 0) || it.qtd % tam === 0) return;
            const q = arredondaLote(it.qtd, tam);
            const preco = it.precoEntrada;
            atualizarItemAcomp(it.id, { qtd: q, valorInvestido: preco > 0 ? +(q * preco).toFixed(2) : it.valorInvestido });
          };
          /* ações mostradas no campo: a gravada; item antigo sem `qtd` mostra a
             quantidade que a conta dele já usa */
          const qtdNoCampo = (it) => {
            if (it.qtd != null) return it.qtd;
            const c = conta(it);
            return c && it.valorInvestido > 0 ? c.acoes : "";
          };
          const avisoQtd = (it) => {
            const tam = loteDe(it.ticker);
            if (it.valorInvestido > 0 && it.qtd === 0 && it.precoEntrada > 0)
              return { cor: T.down, txt: `não dá 1 lote — mín. R$ ${fmtBRL(Math.ceil(it.precoEntrada * tam))}` };
            if (it.qtd > 0 && it.qtd % tam !== 0)
              return { cor: T.amber, txt: `vira ${fmtBRL(arredondaLote(it.qtd, tam))} (lote de ${tam})` };
            return null;
          };
          const campoValor = (it, extra = {}) => (
            <input type="number" min="0" step="1000" inputMode="decimal" value={it.valorInvestido ?? ""} placeholder="—"
              onChange={(e) => mudarValor(it, e.target.value)}
              style={{ ...inputStyle, width: 96, textAlign: "right", padding: "4px 6px", ...extra }} />
          );
          const campoQtd = (it) => (
            <input type="number" min="0" step={loteDe(it.ticker)} inputMode="numeric" value={qtdNoCampo(it)} placeholder="—"
              onChange={(e) => mudarQtd(it, e.target.value)}
              onBlur={() => fecharQtd(it)}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
              style={{ ...inputStyle, width: 82, textAlign: "right", padding: "4px 6px" }} />
          );

          /* Uma CESTA é o conjunto de compras de um grupo numa data. O grupo
             "MIX" existe uma vez; em cada dia ele tem uma cesta diferente, e a
             curva do grupo encadeia todas elas.
             v25 — a conta mudou de lugar (cestasDoGrupo), não de forma: o
             COMPARAR usa a mesma função e não existe número que uma aba vê e
             a outra não. */
          const cestasCache = new Map(acompGrupos.map((g) => [g.id, cestasDoGrupo(porGrupo(g.id), feePct, loteDe)]));

          const statsDe = (gid) => {
            const cs = (cestasCache.get(gid) || []).filter((c) => c.retorno != null);
            if (cs.length === 0) return null;
            let acum = 1, resultado = 0, compra = 0, sobra = 0, acertos = 0;
            for (const c of cs) {
              acum = eqPasso(OPERA, acum, c.retorno);
              resultado += c.resultado; compra += c.compra; sobra += c.sobra;
              if (c.retorno >= 0) acertos++;
            }
            return { nNoites: cs.length, acum: acum - 1, resultado, compra, sobra, acertos };
          };

          const corGrupo = corDoGrupo;
          const LABEL_PADRAO = "Overnight padrão";

          /* ============================================================
             v18 — A CURVA DO PADRÃO NÃO DEPENDE MAIS DE LANÇAMENTO

             Antes, o eixo do gráfico era a união das noites LANÇADAS. Com um
             lançamento, um ponto: era isso o "só aparece o resultado de um
             dia". Só que a cesta padrão é fixa e tem preço no COTAHIST desde
             2023 — dava para reconstruir o histórico inteiro dela sem
             depender de o Thiago ter lançado alguma coisa.

             Agora a cesta é reconstruída pela mesma conta da aba OPERAR
             (valor → lotes → ações → resultado/compra), no intervalo pedido
             aqui embaixo. O grupo de escolha diária continua só nas noites
             lançadas, porque ali a cesta muda todo dia e não há o que
             reconstruir — e o escopo 'operadas' existe para quando você
             quiser a comparação pareada, noite a noite contra o padrão.

             v25 — TUDO PELA DATA DA COMPRA. O padrão vinha indexado pela data
             da venda e os grupos pela da compra: no escopo "só as noites que
             operei", a cesta de 08/09 era pareada com a noite 05→08 do padrão,
             não com a 08→09. Agora a série do padrão é re-rotulada pela compra
             antes de qualquer conta.
             ============================================================ */
          const seriePadrao = serieCestaValores(ds, cestaPadrao, encadear, feePct, loteDe)
            .map((r) => ({ ...r, tsVenda: r.ts, ts: compraDaNoite(ds, r.ts) }))
            .filter((r) => r.ts != null);
          const mapaPadrao = new Map(seriePadrao.map((r) => [r.ts, r.ret]));
          const inicioPadrao = seriePadrao.length ? seriePadrao[0].ts : null;
          const fimPadrao = seriePadrao.length ? seriePadrao[seriePadrao.length - 1].ts : null;

          const gruposComDado = acompGrupos.filter((g) => statsDe(g.id) != null);

          /* v25 — período por dia, aplicado nos DOIS escopos (antes o
             'operadas' ignorava o De/Até) */
          const noPeriodo = (ts) => ts >= (acompIni ?? -Infinity) && ts <= (acompFim ?? Infinity);

          const diasOperados = (() => {
            const s = new Set();
            for (const g of gruposComDado) {
              for (const c of (cestasCache.get(g.id) || [])) if (c.retorno != null && noPeriodo(c.ts)) s.add(c.ts);
            }
            return Array.from(s).sort((a, b) => a - b);
          })();

          const dias = acompEscopo === "periodo"
            ? Array.from(new Set([
                ...seriePadrao.map((r) => r.ts).filter(noPeriodo),
                ...diasOperados,
              ])).sort((a, b) => a - b)
            : diasOperados;

          const statsPadrao = (() => {
            const vals = dias.map((ts) => mapaPadrao.get(ts)).filter((v) => v != null);
            if (vals.length === 0) return null;
            let acum = 1, acertos = 0;
            for (const v of vals) { acum = eqPasso(OPERA, acum, v); if (v >= 0) acertos++; }
            return { nNoites: vals.length, acum: acum - 1, acertos };
          })();

          /* No escopo 'operadas', o padrão acumula só nas MESMAS noites em que
             você operou — é a comparação pareada. No escopo 'periodo' ele
             acumula o intervalo inteiro e os grupos aparecem onde existem.
             v25 — cada linha só existe entre o primeiro e o último ponto que
             ela tem no recorte. Antes o grupo desenhava 0% desde 2023 até a
             primeira cesta, uma reta de "resultado nulo" num período em que
             ele nem existia (o mesmo defeito que o COMPARAR já tinha
             corrigido na v18). */
          const cestasComDadoNoRecorte = new Map(gruposComDado.map((g) => [g.id,
            new Map((cestasCache.get(g.id) || []).filter((c) => c.retorno != null && noPeriodo(c.ts)).map((c) => [c.ts, c]))]));
          const bordaGrupo = new Map(gruposComDado.map((g) => {
            const ks = Array.from(cestasComDadoNoRecorte.get(g.id).keys());
            return [g.id, ks.length ? [Math.min(...ks), Math.max(...ks)] : [Infinity, -Infinity]];
          }));
          const dadosGraf = (() => {
            const acumG = new Map(gruposComDado.map((g) => [g.id, 1]));
            let acumP = 1;
            return dias.map((ts) => {
              const linha = { label: fmtDate(ts) };
              for (const g of gruposComDado) {
                const [ini, fim] = bordaGrupo.get(g.id);
                const chave = "g_" + g.id;
                if (ts < ini || ts > fim) { linha[chave] = null; continue; }
                const c = cestasComDadoNoRecorte.get(g.id).get(ts);
                if (acompVisao === "acum") {
                  if (c) acumG.set(g.id, eqPasso(OPERA, acumG.get(g.id), c.retorno));
                  linha[chave] = +((acumG.get(g.id) - 1) * 100).toFixed(3);
                } else {
                  linha[chave] = c ? +(c.retorno * 100).toFixed(3) : null;
                }
              }
              const rp = mapaPadrao.get(ts);
              if (fimPadrao == null || ts > fimPadrao || ts < inicioPadrao) {
                linha[LABEL_PADRAO] = null;
              } else if (acompVisao === "acum") {
                if (rp != null) acumP = eqPasso(OPERA, acumP, rp);
                linha[LABEL_PADRAO] = +((acumP - 1) * 100).toFixed(3);
              } else {
                linha[LABEL_PADRAO] = rp != null ? +(rp * 100).toFixed(3) : null;
              }
              return linha;
            });
          })();

          /* selo de procedência — a resposta visual para "esse número é o
             certo ou o de quando eu cliquei?" */
          const selo = (origem) => {
            const mapa = {
              cotahist: { txt: "✓ COTAHIST", cor: T.up },
              yahoo: { txt: "⏳ Yahoo", cor: T.amber },
              manual: { txt: "✎ manual", cor: T.amber },
            };
            const s = mapa[origem] || { txt: "⏳ provisório", cor: T.faint };
            return <span style={{ fontSize: 9.5, color: s.cor, letterSpacing: .3 }}>{s.txt}</span>;
          };

          const addManual = (gid) => {
            if (!acompRealTicker) return;
            const arr = ds.byTicker.get(acompRealTicker);
            const ultimo = arr && arr.length ? arr[arr.length - 1] : null;
            const preco = ultimo ? ultimo.fech : null;
            const dataEnvio = ultimo ? ultimo.ts : refTs;
            setAcompItens((prev) => {
              const next = [...prev, {
                id: `${acompRealTicker}_manual_${dataEnvio}_${Date.now()}`,
                ticker: acompRealTicker, estrategiaId: "manual", estrategiaNome: "lançamento manual",
                dataEnvio, grupoId: gid,
                precoEntrada: preco, origemPreco: "provisorio", precoProvisorio: preco,
                valorInvestido: APORTE_PADRAO, qtd: acoesDoValor(APORTE_PADRAO, preco, loteDe(acompRealTicker)) ?? null,
                abertura: null, origemAbertura: null,
              }];
              window.storage.set("ovr3:acomp_itens", JSON.stringify(next)).catch(() => {});
              return next;
            });
            setAcompRealTicker("");
          };

          /* v25 — a tabela de papéis de uma cesta, igual à da v24; só passou a
             ser desenhada dentro do dia aberto */
          const tabelaDaCesta = (cesta) => (
                        <div style={{ overflowX: "auto" }}>
                          <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: T.mono, fontSize: 12 }}>
                            <thead>
                              <tr style={{ color: T.faint, fontSize: 10, letterSpacing: .8 }}>
                                <th style={{ padding: "8px 10px", textAlign: "left", borderBottom: `1px solid ${T.line}` }}>ATIVO</th>
                                <th style={{ padding: "8px 10px", textAlign: "left", borderBottom: `1px solid ${T.line}` }}>ESTRATÉGIA</th>
                                <th style={{ padding: "8px 10px", textAlign: "right", borderBottom: `1px solid ${T.line}` }}>ENTRADA (FECHAMENTO)</th>
                                <th style={{ padding: "8px 10px", textAlign: "right", borderBottom: `1px solid ${T.line}`, color: T.amber }}>VALOR R$ ✎</th>
                                <th style={{ padding: "8px 10px", textAlign: "right", borderBottom: `1px solid ${T.line}`, color: T.amber }}>AÇÕES ✎</th>
                                <th style={{ padding: "8px 10px", textAlign: "right", borderBottom: `1px solid ${T.line}`, color: T.amber }}>LOTE ✎</th>
                                <th style={{ padding: "8px 10px", textAlign: "right", borderBottom: `1px solid ${T.line}` }}>COMPRA EFETIVA</th>
                                <th style={{ padding: "8px 10px", textAlign: "right", borderBottom: `1px solid ${T.line}`, color: T.amber }}>SAÍDA (ABERTURA) ✎</th>
                                <th style={{ padding: "8px 10px", textAlign: "right", borderBottom: `1px solid ${T.line}` }}>RETORNO</th>
                                <th style={{ padding: "8px 10px", textAlign: "right", borderBottom: `1px solid ${T.line}` }}>RESULTADO</th>
                                <th style={{ padding: "8px 10px", borderBottom: `1px solid ${T.line}` }} />
                              </tr>
                            </thead>
                            <tbody>
                              {cesta.itens.map((it) => {
                                const c = conta(it);
                                const tam = loteDe(it.ticker);
                                /* v26 — mesma janela de liquidez de todo o app (20
                                   pregões), medida na data da COMPRA. Serve para o teto
                                   de impacto e para marcar o papel que estava abaixo do
                                   piso quando você comprou. */
                                const volMed = liquidezMedia(ds, it.ticker, it.dataEnvio);
                                const limite = volMed != null ? (volMed * maxImpact) / 100 : null;
                                const estourou = limite != null && c && c.compra > limite;
                                const semLiquidez = volMed == null || volMed < minVolMM * 1e6;
                                const ajustado = it.origemPreco === "cotahist" && it.precoProvisorio != null
                                  && Math.abs(it.precoProvisorio - it.precoEntrada) > 0.005;
                                return (
                                  <tr key={it.id} className="rowhover">
                                    <td style={{ padding: "6px 10px", fontWeight: 700, cursor: "pointer" }}
                                      onClick={() => { setTickerSel(it.ticker); setTab("base"); }}>
                                      {it.ticker}
                                      {semLiquidez && (
                                        <span title={`volume médio de 20 pregões em ${fmtDate(it.dataEnvio)}: ${volMed == null ? "sem dado" : "R$ " + fmtBRL(volMed / 1e6) + " MM"} — abaixo do piso de R$ ${fmtBRL(minVolMM)} MM`}
                                          style={{ color: T.down, fontSize: 10, fontWeight: 400, marginLeft: 6 }}>▼ liq</span>
                                      )}
                                    </td>
                                    <td style={{ padding: "6px 10px", color: T.dim }}>{it.estrategiaNome}</td>
                                    <td style={{ padding: "6px 10px", textAlign: "right" }}>
                                      <div>R$ {it.precoEntrada != null ? numBR(it.precoEntrada) : "—"}</div>
                                      <div>{selo(it.origemPreco)}</div>
                                      {ajustado && (
                                        <div style={{ fontSize: 9.5, color: T.amber }}>
                                          ajustado de {numBR(it.precoProvisorio)}
                                        </div>
                                      )}
                                    </td>
                                    <td style={{ padding: "4px 6px", textAlign: "right", background: T.amberSoft }}>
                                      {campoValor(it, { borderColor: estourou ? T.down : T.line })}
                                      {limite != null && (
                                        <div style={{ fontSize: 9.5, color: estourou ? T.down : T.faint, marginTop: 2 }}>
                                          {estourou ? "acima do " : ""}limite R$ {fmtBRL(limite)}
                                        </div>
                                      )}
                                    </td>
                                    <td style={{ padding: "4px 6px", textAlign: "right", background: T.amberSoft }}>
                                      {campoQtd(it)}
                                      {avisoQtd(it) && (
                                        <div style={{ fontSize: 9.5, color: avisoQtd(it).cor, marginTop: 2 }}>{avisoQtd(it).txt}</div>
                                      )}
                                    </td>
                                    <td style={{ padding: "4px 6px", textAlign: "right", background: T.amberSoft }}>
                                      <input type="number" min="1" step="1" value={tam}
                                        onChange={(e) => persistLotes(it.ticker, Math.max(1, +e.target.value || LOTE_PADRAO))}
                                        style={{ ...inputStyle, width: 58, textAlign: "right", padding: "4px 6px" }}
                                        title="100 para ações e units, 1 para FII, 10 para a maioria dos ETFs" />
                                    </td>
                                    <td style={{ padding: "6px 10px", textAlign: "right", color: T.dim }}>
                                      {c && c.compra > 0 ? (
                                        <>
                                          <div>R$ {fmtBRL(c.compra)}</div>
                                          <div style={{ fontSize: 9.5, color: T.faint }}>
                                            {+c.lotes.toFixed(2)} {c.lotes === 1 ? "lote" : "lotes"} · {fmtBRL(c.acoes)} un
                                          </div>
                                        </>
                                      ) : "—"}
                                    </td>
                                    <td style={{ padding: "4px 6px", textAlign: "right", background: it.origemAbertura === "cotahist" ? "transparent" : T.amberSoft }}>
                                      <input type="number" min="0" step="0.01" value={it.abertura ?? ""} placeholder="—"
                                        disabled={it.origemAbertura === "cotahist"}
                                        onChange={(e) => atualizarItemAcomp(it.id, {
                                          abertura: e.target.value === "" ? null : +e.target.value,
                                          origemAbertura: e.target.value === "" ? null : "manual",
                                        })}
                                        style={{ ...inputStyle, width: 82, textAlign: "right", padding: "4px 6px" }}
                                        title={it.origemAbertura === "cotahist" ? "dado oficial da B3 — não editável" : "manual ou Yahoo; o COTAHIST substitui quando chegar"} />
                                      <div>{selo(it.origemAbertura)}</div>
                                    </td>
                                    <td style={{ padding: "6px 10px", textAlign: "right", fontWeight: 700, color: !c || c.retorno == null ? T.faint : c.retorno >= 0 ? T.up : T.down }}>
                                      {!c || c.retorno == null ? "—" : fmtPct(c.retorno, 2)}
                                    </td>
                                    <td style={{ padding: "6px 10px", textAlign: "right", color: !c || c.resultado == null ? T.faint : c.resultado >= 0 ? T.up : T.down }}>
                                      {!c || c.resultado == null ? "—" : `R$ ${fmtBRL(c.resultado)}`}
                                      {c && c.resultado != null && (
                                        <div style={{ fontSize: 9.5, color: T.faint }}>taxa R$ {fmtBRL(c.custo)}</div>
                                      )}
                                    </td>
                                    <td style={{ padding: "6px 10px", textAlign: "right" }}>
                                      <button onClick={() => removerItemAcomp(it.id)} style={{ ...btnStyle, padding: "2px 7px", fontSize: 10.5, color: T.faint }}>×</button>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
          );

          return (
            <div style={{ display: "grid", gap: 16 }}>

              {/* ---------- cabeçalho e legenda ---------- */}
              <section style={{
                background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: "14px 16px",
                display: "flex", flexWrap: "wrap", gap: 14, alignItems: "center", justifyContent: "space-between",
              }}>
                <div style={{ fontSize: 12.5, color: T.dim, lineHeight: 1.7, maxWidth: 660 }}>
                  Cada compra entra no <b style={{ color: T.text }}>fechamento do leilão</b> e sai na{" "}
                  <b style={{ color: T.text }}>abertura do pregão seguinte</b>. Valor e ações chegam da aba OPERAR
                  (padrão R$ {fmtBRL(APORTE_PADRAO)}, lotes de 100) e andam juntos: mexa no valor e as ações
                  acompanham; mexa nas ações e o valor acompanha. O resultado sai líquido da taxa de {numBR(feePct, 3)}%.
                  <div style={{ marginTop: 6, fontFamily: T.mono, fontSize: 11, color: T.faint }}>
                    {selo("cotahist")} dado oficial, definitivo · {selo("yahoo")} cotação viva ·{" "}
                    {selo("manual")} digitado por você · {selo(null)} preço do momento do clique, ainda não confirmado
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <Chip active={acompVisao === "acum"} onClick={() => setAcompVisao("acum")}>Acumulado</Chip>
                  <Chip active={acompVisao === "diario"} onClick={() => setAcompVisao("diario")}>Diário</Chip>
                  <button onClick={buscarAberturaAoVivoAcomp} disabled={acompBuscando}
                    style={{ ...btnStyle, color: T.up, borderColor: T.up }}
                    title="preenche a abertura pelo Yahoo; nunca por cima de dado oficial">
                    {acompBuscando ? "buscando…" : "🔄 cotação de agora"}
                  </button>
                  <button onClick={() => abrirRelatorioIR(null)}
                    style={{ ...btnStyle, color: T.amber, borderColor: T.amber }}
                    title="relatório do mês para o imposto de renda, com o DARF">
                    📄 relatório IR / DARF
                  </button>
                </div>
              </section>

              {acompMsg && (
                <div style={{ fontFamily: T.mono, fontSize: 12, color: T.dim }}>{acompMsg}</div>
              )}

              {/* ---------- cesta padrão ---------- */}
              <section style={{
                background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: "13px 16px",
                display: "flex", flexWrap: "wrap", gap: 14, alignItems: "center", justifyContent: "space-between",
              }}>
                <div style={{ fontSize: 12.5, color: T.dim, lineHeight: 1.6, flex: "1 1 100%" }}>
                  <b style={{ color: T.text }}>Overnight padrão</b>
                  <div style={{ marginTop: 4, fontSize: 11.5, color: T.faint }}>
                    Cesta fixa, reconstruída do COTAHIST no intervalo escolhido — não
                    depende de lançamento. Mexa nos ativos e no valor de cada um; a curva
                    sai desses valores, com arredondamento de lote igual ao da aba OPERAR.
                    Série disponível desde {inicioPadrao != null ? fmtDate(inicioPadrao) : "—"}.
                  </div>
                </div>

                <div style={{ flex: "1 1 100%" }}>
                  <CarteiraEditor carteira={cestaPadrao} onChange={saveCestaPadrao}
                    tickers={tickers} marked={null} sizing={null} rank={null}
                    titulo="Ativos e valores da cesta" nu
                    abaixoDoPiso={abaixoDoPiso} piso={minVolMM} />
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: 18, alignItems: "flex-end", flex: "1 1 100%" }}>
                  <CamposPeriodo de={acompIni} ate={acompFim} onDe={setAcompIni} onAte={setAcompFim} dates={ds.dates} />
                  <Field label="Escopo do gráfico">
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <Chip active={acompEscopo === "periodo"} onClick={() => setAcompEscopo("periodo")}>
                        Intervalo inteiro
                      </Chip>
                      <Chip active={acompEscopo === "operadas"} onClick={() => setAcompEscopo("operadas")}>
                        Só as noites que operei
                      </Chip>
                    </div>
                  </Field>
                  {statsPadrao && (
                    <div style={{ fontFamily: T.mono, fontSize: 11.5, color: T.faint, paddingBottom: 4 }}>
                      padrão no recorte:{" "}
                      <b style={{ color: statsPadrao.acum >= 0 ? T.up : T.down }}>{fmtPct(statsPadrao.acum, 1)}</b>
                      {" "}em {statsPadrao.nNoites} noites
                    </div>
                  )}
                </div>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: T.dim, cursor: "pointer" }}>
                  <input type="checkbox" checked={encadear}
                    onChange={(e) => {
                      setEncadear(e.target.checked);
                      window.storage.set("ovr3:encadear", e.target.checked ? "1" : "0").catch(() => {});
                    }} />
                  emendar ticker antigo
                  <span style={{ fontSize: 11, color: T.faint }}>
                    (EMBR3→EMBJ3, RRRP3→BRAV3; sem isso a curva só começa em nov/2025)
                  </span>
                </label>
              </section>

              {/* ---------- a organizar ---------- */}
              {pendentes.length > 0 && (
                <section style={{ background: T.panel, border: `1px solid ${T.amber}`, borderRadius: 10, padding: "14px 16px" }}>
                  <div style={{ fontWeight: 650, fontSize: 14, marginBottom: 4 }}>
                    A organizar <span style={{ fontFamily: T.mono, fontSize: 11.5, color: T.amber }}>{pendentes.length}</span>
                  </div>
                  <div style={{ fontSize: 12, color: T.faint, marginBottom: 10 }}>
                    Marcados com ★ em OPERAR ou ESTRATÉGIAS. Escolha o grupo de cada um.
                  </div>
                  <div style={{ display: "grid", gap: 7 }}>
                    {pendentes.map((it) => (
                      <div key={it.id} style={{
                        display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center",
                        padding: "7px 10px", background: T.panelSoft, borderRadius: 7,
                      }}>
                        <b style={{ fontFamily: T.mono, fontSize: 14 }}>{it.ticker}</b>
                        <span style={{ fontSize: 11.5, color: T.dim }}>{it.estrategiaNome}</span>
                        <span style={{ fontFamily: T.mono, fontSize: 11.5, color: T.faint }}>{fmtDate(it.dataEnvio)}</span>
                        <span style={{ fontFamily: T.mono, fontSize: 11.5 }}>
                          R$ {it.precoEntrada != null ? numBR(it.precoEntrada) : "—"} {selo(it.origemPreco)}
                        </span>
                        {/* v33 — valor e ações já vêm da aba OPERAR; editáveis aqui */}
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <span style={{ fontSize: 11.5, color: T.faint }}>R$</span>
                          {campoValor(it)}
                          <span style={{ fontSize: 11.5, color: T.faint }}>ações</span>
                          {campoQtd(it)}
                          {avisoQtd(it) && <span style={{ fontSize: 10.5, color: avisoQtd(it).cor }}>{avisoQtd(it).txt}</span>}
                        </span>
                        <span style={{ flex: 1 }} />
                        <select value="" onChange={(e) => e.target.value && atualizarItemAcomp(it.id, { grupoId: e.target.value })}
                          style={{ ...inputStyle, minWidth: 150 }}>
                          <option value="">mandar para…</option>
                          {acompGrupos.map((g) => <option key={g.id} value={g.id}>{g.nome}</option>)}
                        </select>
                        <button onClick={() => removerItemAcomp(it.id)} style={{ ...btnStyle, padding: "3px 8px", fontSize: 11, color: T.faint }}>×</button>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* ---------- gráfico comparativo ---------- */}
              <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: "14px 16px" }}>
                <div style={{ fontWeight: 650, fontSize: 15, marginBottom: 2 }}>
                  {acompVisao === "acum" ? "Retorno acumulado" : "Retorno por noite"}
                </div>
                <div style={{ fontSize: 11.5, color: T.faint, marginBottom: 10 }}>
                  Sempre em %, líquido de taxa, cada ponto pela data da compra (a data da cesta).
                  {acompEscopo === "operadas"
                    ? " O Overnight padrão acumula só nas mesmas noites em que seus grupos operaram, para a comparação ser de igual para igual."
                    : " O Overnight padrão cobre o intervalo inteiro; cada grupo aparece da primeira à última cesta dele."}
                </div>
                {dias.length === 0 ? (
                  <div style={{ padding: "26px 0", textAlign: "center", color: T.faint, fontSize: 13 }}>
                    Sem noite fechada ainda. Informe o valor investido e espere a abertura do pregão seguinte.
                  </div>
                ) : (
                  <div style={{ height: 300 }}>
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={dadosGraf} margin={{ top: 6, right: 14, bottom: 4, left: 0 }}>
                        <XAxis dataKey="label" tick={{ fill: T.faint, fontSize: 10, fontFamily: T.mono }}
                          minTickGap={40} axisLine={{ stroke: T.line }} tickLine={false} />
                        <YAxis tick={{ fill: T.faint, fontSize: 10, fontFamily: T.mono }}
                          axisLine={{ stroke: T.line }} tickLine={false}
                          tickFormatter={(v) => v.toFixed(1) + "%"} width={54} />
                        <Tooltip contentStyle={{ background: T.panelSoft, border: `1px solid ${T.line}`, fontFamily: T.mono, fontSize: 12 }}
                          labelStyle={{ color: T.dim }} formatter={(v) => (v == null ? "—" : v.toFixed(2) + "%")} />
                        <Legend wrapperStyle={{ fontFamily: T.mono, fontSize: 11.5 }} />
                        <ReferenceLine y={0} stroke={T.line} />
                        <Line type="monotone" dataKey={LABEL_PADRAO} stroke={T.dim}
                          dot={false} strokeWidth={1.6} strokeDasharray="5 3"
                          connectNulls={acompVisao === "acum"} />
                        {gruposComDado.map((g) => (
                          <Line key={g.id} type="monotone" dataKey={"g_" + g.id} name={g.nome}
                            stroke={corGrupo(g, acompGrupos.indexOf(g))}
                            dot={false} strokeWidth={acompVisao === "acum" ? 2 : 1.3}
                            connectNulls={acompVisao === "acum"} />
                        ))}
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </section>

              {/* ---------- novo grupo ---------- */}
              <section style={{
                background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: "12px 16px",
                display: "flex", gap: 9, alignItems: "center", flexWrap: "wrap",
              }}>
                <span style={{ fontSize: 12, color: T.faint }}>novo grupo:</span>
                <input value={acompNovoGrupoNome} onChange={(e) => setAcompNovoGrupoNome(e.target.value)}
                  placeholder="ex: MIX, Reversão Clássica…" style={{ ...inputStyle, minWidth: 210 }} />
                <button onClick={() => { if (criarGrupoSimulacao(acompNovoGrupoNome)) setAcompNovoGrupoNome(""); }}
                  style={{ ...btnStyle, color: T.amber, borderColor: T.amber }}>+ criar</button>
                <span style={{ fontSize: 11.5, color: T.faint }}>
                  o mesmo grupo recebe uma cesta nova a cada dia; a curva soma todas
                </span>
              </section>

              {/* ============================================================
                  v25 — GRUPOS EM TRÊS NÍVEIS: MÊS → DIA → PAPÉIS

                  Cada cesta nova entrava embaixo da anterior e o grupo só
                  crescia. Agora o grupo abre em meses, o mês em dias (uma
                  cesta por dia) e o dia na tabela dos papéis. Cada cabeçalho
                  resume o nível de baixo, então dá para ler o grupo inteiro
                  recolhido. Mais recente em cima: o mês e o dia de agora
                  abertos, o passado recolhido. O que você abrir ou fechar fica
                  lembrado; cesta com valor faltando abre sozinha, porque ali
                  tem ação a fazer.
                  ============================================================ */}
              {acompGrupos.map((g, gi) => {
                const cestas = cestasCache.get(g.id) || [];
                const st = statsDe(g.id);
                const nItens = porGrupo(g.id).length;
                const cor = corGrupo(g, gi);

                /* meses, do mais recente para o mais antigo; dias idem */
                const porMes = new Map();
                for (const c of cestas.slice().reverse()) {
                  const ym = ymOf(c.ts);
                  if (!porMes.has(ym)) porMes.set(ym, []);
                  porMes.get(ym).push(c);
                }
                const meses = Array.from(porMes.entries()).map(([ym, cs]) => {
                  const fechadas = cs.filter((c) => c.retorno != null);
                  let acum = 0, resultado = 0, acertos = 0;
                  for (const c of fechadas) {
                    acum = eqPasso(OPERA, acum, c.retorno);    // base fixa: soma
                    resultado += c.resultado;
                    if (c.retorno >= 0) acertos++;
                  }
                  return {
                    ym, cestas: cs, nFechadas: fechadas.length, acum, resultado, acertos,
                    nCompras: cs.reduce((a, c) => a + c.itens.length, 0),
                    pendentes: cs.filter((c) => c.semValor > 0).length,
                    abertas: cs.filter((c) => c.retorno == null).length,
                  };
                });
                const cestaMaisRecente = cestas.length ? cestas[cestas.length - 1].ts : null;
                const mesMaisRecente = meses.length ? meses[0].ym : null;

                const kG = `g:${g.id}`;
                const kM = (ym) => `m:${g.id}:${ym}`;
                const kD = (ts) => `d:${g.id}:${ts}`;
                const grupoAberto = acompAbertos[kG] ?? true;
                const mesAberto = (m) => acompAbertos[kM(m.ym)] ?? (m.ym === mesMaisRecente || m.pendentes > 0);
                const diaAberto = (c) => acompAbertos[kD(c.ts)] ?? (c.ts === cestaMaisRecente || c.semValor > 0);
                const algoAberto = meses.some((m) => mesAberto(m) && m.cestas.some((c) => diaAberto(c)));
                const tudo = (valor) => {
                  const patch = {};
                  for (const m of meses) {
                    patch[kM(m.ym)] = valor;
                    for (const c of m.cestas) patch[kD(c.ts)] = valor;
                  }
                  definirAbertos(patch);
                };
                /* cabeçalho clicável também pelo teclado */
                const alternavel = (chave, aberto) => ({
                  role: "button", tabIndex: 0, "aria-expanded": aberto, "data-no": chave,
                  onClick: () => definirAbertos({ [chave]: !aberto }),
                  onKeyDown: (e) => {
                    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); definirAbertos({ [chave]: !aberto }); }
                  },
                });
                const seta = (aberto) => (
                  <span aria-hidden="true" style={{ display: "inline-block", width: 12, color: T.faint, fontFamily: T.mono }}>
                    {aberto ? "▾" : "▸"}
                  </span>
                );
                const resumo = (acum, resultado, acertos, n, rotulo) => (
                  <span style={{ fontFamily: T.mono, fontSize: 12.5 }}>
                    <b style={{ color: acum >= 0 ? T.up : T.down }}>{fmtPct(acum, 2)}</b>
                    <span style={{ color: T.faint }}> {rotulo} · </span>
                    <b style={{ color: resultado >= 0 ? T.up : T.down }}>R$ {fmtBRL(resultado)}</b>
                    <span style={{ color: T.faint }}> · {acertos}/{n} {n === 1 ? "noite" : "noites"}</span>
                  </span>
                );

                return (
                  <section key={g.id} style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, overflow: "hidden" }}>
                    <div style={{
                      padding: "14px 18px", borderBottom: grupoAberto ? `1px solid ${T.line}` : "none", display: "flex",
                      justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10,
                    }}>
                      <div {...alternavel(kG, grupoAberto)}
                        style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", userSelect: "none" }}
                        title={grupoAberto ? "recolher o grupo" : "abrir o grupo"}>
                        {seta(grupoAberto)}
                        <span style={{ width: 9, height: 9, borderRadius: 9, background: cor }} />
                        <span style={{ fontWeight: 650, fontSize: 15 }}>{g.nome}</span>
                        <span style={{ fontSize: 11, fontFamily: T.mono, color: T.faint }}>
                          {cestas.length} {cestas.length === 1 ? "cesta" : "cestas"} · {nItens} {nItens === 1 ? "compra" : "compras"}
                        </span>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                        {st && resumo(st.acum, st.resultado, st.acertos, st.nNoites, "acumulado")}
                        {grupoAberto && meses.length > 0 && (
                          <button onClick={() => tudo(!algoAberto)}
                            style={{ ...btnStyle, padding: "4px 9px", fontSize: 11, color: T.dim }}>
                            {algoAberto ? "recolher tudo" : "abrir tudo"}
                          </button>
                        )}
                        {nItens > 0 && (
                          <button onClick={() => abrirRelatorioIR(g.id)} style={{ ...btnStyle, padding: "4px 9px", fontSize: 11, color: T.amber }}
                            title="relatório deste grupo para o imposto de renda">
                            relatório IR
                          </button>
                        )}
                        {g.tipo === "sim" && (
                          <button onClick={() => removerGrupoSimulacao(g.id)} style={{ ...btnStyle, padding: "4px 9px", fontSize: 11, color: T.faint }}>
                            excluir grupo
                          </button>
                        )}
                      </div>
                    </div>

                    {grupoAberto && (
                      <div style={{
                        padding: "10px 18px", borderBottom: `1px solid ${T.line}`, display: "flex",
                        flexWrap: "wrap", gap: 10, alignItems: "center", background: T.panelSoft,
                      }}>
                        <span style={{ fontSize: 11.5, color: T.faint }}>lançar direto neste grupo:</span>
                        <select value={acompRealTicker} onChange={(e) => setAcompRealTicker(e.target.value)} style={{ ...inputStyle, minWidth: 110 }}>
                          <option value="">ativo…</option>
                          <optgroup label={`passam no piso (${fmtBRL(minVolMM)} MM)`}>
                            {tickers.filter((t) => !abaixoDoPiso(t)).map((t) => <option key={t} value={t}>{t}</option>)}
                          </optgroup>
                          <optgroup label="abaixo do piso de liquidez">
                            {tickers.filter((t) => abaixoDoPiso(t)).map((t) => <option key={t} value={t}>{t}</option>)}
                          </optgroup>
                        </select>
                        <button onClick={() => addManual(g.id)} style={{ ...btnStyle, color: T.amber, borderColor: T.amber }}>
                          + adicionar
                        </button>
                        {st && Math.abs(st.sobra) >= 0.01 && (
                          <span style={{ fontSize: 11.5, color: T.faint, marginLeft: "auto", fontFamily: T.mono }}>
                            sobra em caixa por arredondamento de lote: R$ {fmtBRL(st.sobra)}
                          </span>
                        )}
                      </div>
                    )}

                    {grupoAberto && (cestas.length === 0 ? (
                      <div style={{ padding: "24px 18px", textAlign: "center", color: T.faint, fontSize: 13 }}>
                        Nenhuma cesta neste grupo ainda.
                      </div>
                    ) : meses.map((m) => {
                      const aM = mesAberto(m);
                      const y = Math.floor(m.ym / 100), mm = m.ym % 100;
                      return (
                        <div key={m.ym}>
                          {/* ---- nível MÊS ---- */}
                          <div {...alternavel(kM(m.ym), aM)} style={{
                            padding: "10px 18px", background: T.panelSoft, borderBottom: `1px solid ${T.line}`,
                            borderLeft: `3px solid ${aM ? cor : "transparent"}`, cursor: "pointer", userSelect: "none",
                            display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8,
                          }}>
                            <span style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              {seta(aM)}
                              <span style={{ fontWeight: 650, fontSize: 13.5, textTransform: "capitalize" }}>
                                {MESES_LONGOS[mm - 1]} {y}
                              </span>
                              <span style={{ fontSize: 12, color: cor, fontWeight: 600 }}>{g.nome}</span>
                              <span style={{ fontSize: 11, fontFamily: T.mono, color: T.faint }}>
                                {m.cestas.length} {m.cestas.length === 1 ? "cesta" : "cestas"} · {m.nCompras} {m.nCompras === 1 ? "compra" : "compras"}
                              </span>
                              {m.pendentes > 0 && (
                                <span style={{ fontSize: 11, fontFamily: T.mono, color: T.amber }}>
                                  {m.pendentes} {m.pendentes === 1 ? "cesta" : "cestas"} com valor faltando
                                </span>
                              )}
                            </span>
                            {m.nFechadas > 0
                              ? resumo(m.acum, m.resultado, m.acertos, m.nFechadas, "no mês")
                              : <span style={{ fontFamily: T.mono, fontSize: 12, color: T.faint }}>sem noite fechada</span>}
                          </div>

                          {/* ---- nível DIA (uma cesta) ---- */}
                          {aM && m.cestas.map((cesta) => {
                            const aD = diaAberto(cesta);
                            const dow = DOW[new Date(cesta.ts).getUTCDay()].slice(0, 3);
                            return (
                              <div key={cesta.ts}>
                                <div {...alternavel(kD(cesta.ts), aD)} style={{
                                  padding: "8px 18px 8px 34px", background: T.bg, borderBottom: `1px solid ${T.line}`,
                                  cursor: "pointer", userSelect: "none",
                                  display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8,
                                }}>
                                  <span style={{ fontFamily: T.mono, fontSize: 12, color: T.text, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                    {seta(aD)}
                                    <span>cesta de {fmtDate(cesta.ts)}</span>
                                    <span style={{ color: T.faint }}>{dow} · {cesta.itens.length} {cesta.itens.length === 1 ? "papel" : "papéis"}</span>
                                    {cesta.semValor > 0 && (
                                      <span style={{ color: T.amber }}>· {cesta.semValor} sem valor</span>
                                    )}
                                    {(() => {
                                      const n = cesta.itens.filter((it) => {
                                        const v = liquidezMedia(ds, it.ticker, it.dataEnvio);
                                        return v == null || v < minVolMM * 1e6;
                                      }).length;
                                      return n > 0 ? <span style={{ color: T.down }}>· ▼ {n} abaixo do piso</span> : null;
                                    })()}
                                  </span>
                                  <span style={{ fontFamily: T.mono, fontSize: 12 }}>
                                    {cesta.retorno == null ? (
                                      <span style={{ color: T.faint }}>
                                        {cesta.semValor === cesta.itens.length ? "informe o valor de cada papel" : "aguardando abertura do pregão seguinte"}
                                      </span>
                                    ) : (
                                      <>
                                        <span style={{ color: T.faint }}>investido R$ {fmtBRL(cesta.compra)} · </span>
                                        <span style={{ color: T.faint }} title="papéis que fecharam a noite no lucro, já com taxa">
                                          {cesta.positivos}/{cesta.comDado} no lucro ·{" "}
                                        </span>
                                        <b style={{ color: cesta.retorno >= 0 ? T.up : T.down }}>{fmtPct(cesta.retorno, 2)}</b>
                                        <span style={{ color: T.faint }}> · </span>
                                        <b style={{ color: cesta.resultado >= 0 ? T.up : T.down }}>R$ {fmtBRL(cesta.resultado)}</b>
                                      </>
                                    )}
                                  </span>
                                </div>
                                {aD && tabelaDaCesta(cesta)}
                              </div>
                            );
                          })}
                        </div>
                      );
                    }))}
                  </section>
                );
              })}

              {/* ---------- v34: relatório de IR / DARF ---------- */}
              <RelatorioIR ds={ds} itens={acompItens} grupos={acompGrupos} feePct={feePct} lotes={lotes}
                tiposIR={tiposIR} onTipo={definirTipoIR} ajustes={irAjustes} onAjuste={definirAjusteIR}
                nOrganizar={pendentes.length} pedido={pedidoRelIR} />
            </div>
          );
        })()}

        {/* ======================= ABA COMPARAR ESTRATÉGIAS ======================= */}
        {ds && tab === "comparar" && (() => {
          /* v25 — saiu daqui um bloco morto desde a v18 (séries OVER/POS/IBOV
             da carteira do MÊS A MÊS, montadas a cada renderização para um
             gráfico que não existe mais nesta aba).

             GRUPOS DO RESULTADOS NO COMPARADOR. Cada grupo entra como mais
             uma série, com a mesma conta do cabeçalho da cesta (resultado ÷
             capital efetivo, líquido de taxa) e no mesmo formato das
             estratégias: curva, linha na tabela e cartão de contribuição por
             ativo com o contador de noites. O grupo é lido ao vivo — lançar
             uma cesta nova não exige rodar o backtest de novo —, mas sempre
             recortado pela janela da RODADA, para nunca falar de um período
             diferente do das estratégias no mesmo eixo. */
          const loteDeC = (tk) => lotes[tk] ?? LOTE_PADRAO;
          const cestasPorGrupo = acompGrupos.map((g, gi) => ({
            g, gi, cestas: cestasDoGrupo(acompItens.filter((it) => it.grupoId === g.id), feePct, loteDeC),
          }));
          /* v31 — noites (data da COMPRA) em que algum grupo do RESULTADOS tem
             cesta com resultado dentro do De/Até. É o conjunto usado pelo escopo
             "só as noites que operei". */
          const noitesOperadas = (() => {
            const set = new Set();
            for (const x of cestasPorGrupo) for (const c of x.cestas)
              if (c.retorno != null && c.ts >= (btIni ?? -Infinity) && c.ts <= (btFim ?? Infinity)) set.add(c.ts);
            return set;
          })();
          const inicioGrupos = (() => {
            let m = null;
            for (const x of cestasPorGrupo) for (const c of x.cestas)
              if (c.retorno != null && (m == null || c.ts < m)) m = c.ts;
            return m;
          })();
          return (
            <>
              {/* ============ BACKTEST DE ESTRATÉGIAS ============ */}
              <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: "16px 18px", marginBottom: 20 }}>
                <div style={{ fontWeight: 650, fontSize: 15, marginBottom: 4 }}>Backtest de estratégias</div>
                <div style={{ fontSize: 12, color: T.dim, lineHeight: 1.65, marginBottom: 14 }}>
                  Repete a operação noite a noite dentro do período: no fechamento de cada pregão,
                  ordena os ativos usando só os dados até aquele dia, compra os primeiros em peso igual
                  e realiza na abertura seguinte. Nenhum dado do dia seguinte entra na escolha,
                  então o resultado não é enviesado por informação que você não teria na hora.
                  As três estratégias usam os mesmos filtros de volume e tamanho, e diferem
                  <b style={{ color: T.text }}> apenas em como escolhem o ativo</b>: pela média
                  da janela, pela média aparada da janela, ou pelo sinal de reversão do próprio
                  pregão (caiu 2%+ e fechou colado na mínima). A reversão não tem sinal todo dia —
                  nessas noites o capital fica parado, e a coluna SEM SINAL mostra quantas foram.
                  Todas respeitam o piso de liquidez de CONFIGURAÇÕES (R$ {fmtBRL(minVolMM)} MM de volume
                  médio em 20 pregões, descartados os 10% de maior volume), medido no dia da compra.
                  <div style={{ marginTop: 6 }}>
                    Cada ponto é uma noite, pela <b style={{ color: T.text }}>data da compra</b> — a mesma
                    da cesta no RESULTADOS. O período conta as noites compradas entre De e Até.
                    Os grupos do RESULTADOS entram marcados com ◆, com as cestas que você lançou.
                  </div>
                  <div style={{ marginTop: 6 }}>
                    <b style={{ color: T.text }}>Rodada:</b> percorre a base inteira de uma vez.
                    Mudar De/Até ou o escopo só recorta o que já foi calculado — o resultado de cada
                    noite é o mesmo em qualquer recorte, porque a escolha do papel olha só para trás.
                    Rodar de novo só é preciso quando muda algo em CONFIGURAÇÕES (piso de liquidez,
                    taxa, preço mínimo, papéis por estratégia, termômetro ou janela) ou a cesta padrão.
                  </div>
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: 14, alignItems: "flex-end", marginBottom: 14 }}>
                  <CamposPeriodo de={btIni} ate={btFim} onDe={setBtIni} onAte={setBtFim} dates={ds.dates} />
                  {/* v31 — mesmo filtro da aba RESULTADOS. Nenhum dos dois pede
                      backtest novo: os dois recortam a rodada que já existe. */}
                  <Field label="Escopo do gráfico">
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <Chip active={btEscopo === "periodo"} onClick={() => setBtEscopo("periodo")}>
                        Intervalo inteiro
                      </Chip>
                      <Chip active={btEscopo === "operadas"} onClick={() => setBtEscopo("operadas")}
                        disabled={noitesOperadas.size === 0}>
                        Só as noites que operei
                      </Chip>
                    </div>
                    <div style={{ fontSize: 10.5, color: T.faint, marginTop: 5, maxWidth: 330, lineHeight: 1.5 }}>
                      {noitesOperadas.size === 0
                        ? "Nenhuma cesta lançada no período — o filtro por noites operadas fica sem noite para comparar."
                        : `${noitesOperadas.size} noite(s) lançada(s) no período. No escopo pareado, todas as curvas contam só essas noites.`}
                    </div>
                  </Field>
                  {/* v25 — atalho para o recorte que interessa quando o assunto é
                      um grupo do RESULTADOS: comparar a partir da primeira cesta.
                      Grupo com 3 noites contra estratégias de 12 meses não
                      compara nada. */}
                  {inicioGrupos != null && (
                    <button onClick={() => { setBtIni(inicioGrupos); setBtFim(ultimoDaBase); }}
                      style={{ ...btnStyle, fontSize: 11.5, color: T.dim }}
                      title="De = primeira cesta com resultado nos grupos do RESULTADOS; Até = último pregão">
                      desde a 1ª cesta dos grupos · {fmtDate(inicioGrupos)}
                    </button>
                  )}
                  {/* v35 — a janela do motor antigo e o Top N saíram daqui: os dois
                      moram em CONFIGURAÇÕES. O "Top N" deste gráfico passou a ser o
                      mesmo "Papéis por estratégia" do OPERAR, então o MIX medido
                      aqui é o mesmo que você opera. */}
                  <div style={{ fontSize: 11, color: T.faint, lineHeight: 1.6, maxWidth: 330, alignSelf: "center" }}>
                    {btTopN} papéis por estratégia · MIX com {cfg.queda} papéis em dia de queda e {cfg.normal} nos
                    outros · MÉDIA e MÉDIA APARADA com janela de {btLb} pregões —{" "}
                    <button onClick={() => setGrupoTab("config")}
                      style={{ background: "none", border: "none", padding: 0, color: T.amber, cursor: "pointer", fontSize: 11, textDecoration: "underline" }}>
                      mudar em CONFIGURAÇÕES
                    </button>
                  </div>
                  <button onClick={rodarComparacao} disabled={btRodando || btIni == null}
                    style={{ ...btnStyle, color: T.amber, borderColor: T.amber, padding: "9px 16px" }}>
                    {btRodando ? "rodando…" : "▶ rodar comparação"}
                  </button>
                  {/* v29 — a planilha não depende de ter rodado o gráfico: ela
                      refaz as operações do zero, no mesmo período e com os
                      mesmos parâmetros que estão nos campos acima. */}
                  <button onClick={baixarOperacoes} disabled={xlsRodando || !indPack || btIni == null}
                    title="uma aba por estratégia, uma linha por compra: data, TOP, OHLC, volume, resultado e indicadores. Usa o período De/Até desta aba — a base inteira gera arquivo grande"
                    style={{ ...btnStyle, padding: "9px 14px" }}>
                    {xlsRodando ? "gerando…" : "⬇ Excel das operações"}
                  </button>
                </div>
                {xlsMsg && (
                  <div style={{ fontFamily: T.mono, fontSize: 11.5, color: T.dim, marginTop: -4, marginBottom: 6 }}>
                    {xlsMsg}
                  </div>
                )}

                {btRodando && (
                  <div style={{ fontSize: 12.5, color: T.faint }}>
                    Percorrendo pregão a pregão. Janelas longas em períodos longos demoram alguns segundos.
                  </div>
                )}

                {btRes?.erro && (
                  <div style={{ fontSize: 12.5, color: T.down }}>{btRes.erro}</div>
                )}

                {/* v31 — o aviso some quando você só mexe no período: o De/Até
                    recorta a rodada que já existe. Ele volta quando muda um
                    parâmetro que realmente altera o cálculo. */}
                {btRes && !btRes.erro && btRes.params && btRes.params.assin !== assinaturaBt && (
                  <div style={{
                    fontSize: 12.5, color: T.amber, border: `1px solid ${T.amber}`,
                    borderRadius: 8, padding: "9px 12px", marginBottom: 12, lineHeight: 1.55,
                  }}>
                    Algum parâmetro mudou depois desta rodada (algo em CONFIGURAÇÕES, a cesta padrão
                    ou a base foi sincronizada). O gráfico abaixo
                    ainda é o da rodada anterior — aperte “rodar comparação” para recalcular.
                  </div>
                )}

                {btRes && !btRes.erro && (() => {
                  const N = btRes.novas || {};
                  /* v18 — O OVERNIGHT PADRÃO ENTRA AQUI DENTRO.
                     Ele era a segunda janela desta aba, num painel separado com
                     eixo próprio, o que tornava impossível fazer a única coisa
                     que interessa: ver a cesta fixa contra as estratégias na
                     MESMA escala, no MESMO período. Agora é só mais uma série,
                     com o mesmo recorte btIni/btFim das outras. */
                  const padraoRes = btRes.padrao ?? null;
                  /* Limites da RODADA, não do seletor de agora. Se o usuário
                     mexeu no mês e ainda não rodou, o gráfico continua honesto
                     sobre o período que ele realmente representa. */
                  const runIni = btRes.params?.tsIni ?? -Infinity;
                  const runFim = btRes.params?.tsFim ?? Infinity;

                  /* v31 — JANELA EXIBIDA. A rodada cobre a base inteira; o De/Até
                     só recorta o que já está calculado, sem rodar nada de novo. */
                  const vistaIni = Math.max(btIni ?? -Infinity, runIni);
                  const vistaFim = Math.min(btFim ?? Infinity, runFim);

                  /* v25 — a janela dos grupos é a da rodada, travada na última
                     compra que a base avaliava quando o botão foi apertado. */
                  const ateGrupos = Math.min(vistaFim, btRes.params?.compraMax ?? vistaFim);

                  const permitidas = btEscopo === "operadas" && noitesOperadas.size > 0 ? noitesOperadas : null;
                  const recortar = (r, ate = vistaFim) => recortarRes(r, ds, vistaIni, ate, permitidas);
                  const ESTRAT = [
                    ...(padraoRes ? [{
                      id: "cesta_padrao",
                      nome: `Overnight padrão · ${btRes.nCesta ?? 0} ativos`,
                      cor: "#E8E8E8", res: recortar(padraoRes),
                    }] : []),
                    ...cestasPorGrupo.map(({ g, gi, cestas }) => ({
                      id: "g_" + g.id, nome: `◆ ${g.nome}`, cor: corDoGrupo(g, gi), grupo: true,
                      res: recortar(resDoGrupo(cestas, ds, vistaIni, ateGrupos), ateGrupos),
                    })),
                    { id: "media", nome: "Escolha pela MÉDIA", cor: T.amber, res: recortar(btRes.media) },
                    { id: "aparada", nome: "Escolha pela MÉDIA APARADA", cor: "#4CC9F0", res: recortar(btRes.aparada) },
                    { id: "reversao", nome: "Queda Forte no Fundo", cor: "#C77DFF", res: recortar(btRes.reversao) },
                    ...ESTRATEGIAS.map((e) => ({
                      id: "n_" + e.id, nome: e.nome, cor: e.cor, res: recortar(N[e.id]),
                    })),
                    { id: "n_consenso", nome: "Consenso Cruzado", cor: "#FFD166", res: recortar(N.consenso) },
                    { id: "n_mix", nome: "MIX", cor: "#06D6A0", res: recortar(N.mix) },
                    { id: "n_mix_nr", nome: "MIX sem repetir", cor: COR_MIX_NR, res: recortar(N.mix_nr) },
                    { id: "n_mix_nr_fixo", nome: "MIX sem repetir · sem termômetro", cor: COR_MIX_NR_FIXO, res: recortar(N.mix_nr_fixo) },
                  ];
                  /* v35 — o que foi escondido em CONFIGURAÇÕES não entra na lista nem
                     no gráfico. Os grupos ◆ saem todos juntos pela chave "grupos". */
                  const ok = ESTRAT.filter((e) => e.res && !e.res.erro
                    && !ocultos.has(e.grupo ? "grupos" : e.id));
                  /* v25 — nunca vazio: se o que está marcado não tem curva neste
                     recorte (ex.: só um grupo sem cesta no período), mostra a
                     primeira série disponível em vez de quebrar a aba. */
                  const marcadas = ok.filter((e) => btSel.has(e.id));
                  const validas = marcadas.length ? marcadas : ok.slice(0, 1);
                  if (ok.length === 0) {
                    return <div style={{ fontSize: 12.5, color: T.down }}>
                      {btRes.media?.erro || btRes.aparada?.erro || btRes.reversao?.erro || "Sem resultado."}
                    </div>;
                  }

                  /* a última série VISÍVEL não sai (antes contava marcadas sem curva) */
                  const alternar = (id) => setBtSel((prev) => {
                    const n = new Set(prev);
                    if (n.has(id)) {
                      if (ok.filter((e) => n.has(e.id)).length > 1) n.delete(id);
                    } else n.add(id);
                    return n;
                  });

                  /* v25 — o eixo passa a ser a data da COMPRA de cada noite (o
                     mesmo rótulo da cesta no RESULTADOS). Os motores entregam a
                     curva pela data da venda; a troca é só de rótulo. */
                  const pontos = new Map(ok.map((e) => [e.id,
                    e.res.curva.map((c) => ({ ...c, ts: c.tsCompra ?? compraDaNoite(ds, c.ts) ?? c.ts }))]));
                  /* Eixo de tempo: união das séries, MAS presa ao intervalo da
                     rodada. Antes o eixo era a união pura, então qualquer série
                     que passasse do limite arrastava o gráfico inteiro junto. */
                  const todosTs = eixoDoGrafico(ok.map((e) => ({ curva: pontos.get(e.id) })), vistaIni, vistaFim);
                  const mapaEq = new Map(ok.map((e) => [e.id, new Map(pontos.get(e.id).map((c) => [c.ts, c.eq]))]));
                  const mapaRet = new Map(ok.map((e) => [e.id, new Map(pontos.get(e.id).map((c) => [c.ts, c.ret]))]));
                  const primeiroTs = new Map(ok.map((e) => { const p = pontos.get(e.id); return [e.id, p.length ? p[0].ts : Infinity]; }));
                  const ultimoTs = new Map(ok.map((e) => { const p = pontos.get(e.id); return [e.id, p.length ? p[p.length - 1].ts : -Infinity]; }));

                  /* No acumulado, noite sem operação repete o patrimônio anterior
                     (linha reta). No diário, fica vazio mesmo — não houve operação.
                     ANTES do primeiro ponto da série, porém, fica null: repetir o
                     capital inicial ali desenhava uma reta em 0% num período em que
                     a estratégia simplesmente não existia, o que dá a impressão de
                     resultado nulo quando na verdade não há resultado nenhum.
                     v25 — grupo também termina na última cesta: depois dela não há
                     decisão de "não operar", só ausência de lançamento. */
                  const ultimo = new Map(ok.map((e) => [e.id, 1]));
                  const dadosGraf = todosTs.map((ts) => {
                    const linha = { label: fmtDate(ts) };
                    for (const e of validas) {
                      if (ts < primeiroTs.get(e.id) || (e.grupo && ts > ultimoTs.get(e.id))) { linha[e.id] = null; continue; }
                      if (btVisao === "acum") {
                        const v = mapaEq.get(e.id).get(ts);
                        if (v != null) ultimo.set(e.id, v);
                        linha[e.id] = +((ultimo.get(e.id) - 1) * 100).toFixed(3);
                      } else {
                        const r = mapaRet.get(e.id).get(ts);
                        linha[e.id] = r == null ? null : +(r * 100).toFixed(3);
                      }
                    }
                    return linha;
                  });

                  const vencedora = validas.slice().sort((a, b) => b.res.stats.total - a.res.stats.total)[0];

                  return (
                    <>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 20, alignItems: "flex-end", marginTop: 4, marginBottom: 10 }}>
                        <Field label="Visão do gráfico">
                          <div style={{ display: "flex", gap: 6 }}>
                            <Chip active={btVisao === "acum"} onClick={() => setBtVisao("acum")}>Acumulado</Chip>
                            <Chip active={btVisao === "diario"} onClick={() => setBtVisao("diario")}>Resultado diário</Chip>
                          </div>
                        </Field>
                        {/* v19 — este bloco saiu do <Field> de propósito. Field
                            renderiza um <label>, e um <button> dentro de um label
                            corre o risco de acionar o primeiro checkbox do grupo.
                            Aqui a etiqueta é desenhada à mão, sem <label> em volta. */}
                        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                          <span style={{ fontSize: 10.5, letterSpacing: 1.4, textTransform: "uppercase", color: T.faint, fontFamily: T.mono }}>
                            Estratégias exibidas
                          </span>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 14 }}>
                            {/* v19 — o "?" fica FORA do <label>. Dentro dele, o clique
                                no botão era capturado pelo label e ligava/desligava a
                                série no gráfico junto com o balão. */}
                            {ok.map((e) => (
                              <span key={e.id} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                                <label style={{
                                  display: "flex", alignItems: "center", gap: 7, cursor: "pointer",
                                  fontSize: 12.5, color: btSel.has(e.id) ? T.text : T.faint, userSelect: "none",
                                }}>
                                  <input type="checkbox" checked={btSel.has(e.id)}
                                    onChange={() => alternar(e.id)}
                                    style={{ width: 16, height: 16, accentColor: e.cor, cursor: "pointer" }} />
                                  <span style={{ width: 10, height: 10, borderRadius: 2, background: e.cor, display: "inline-block" }} />
                                  {e.nome}
                                </label>
                                <AjudaEstrategia id={e.id} nomeExibido={e.nome} cor={e.cor} aoAbrirManual={abrirManual} />
                              </span>
                            ))}
                          </div>
                          <div style={{ fontSize: 10.5, color: T.faint, marginTop: 2 }}>
                            clique no <b style={{ color: T.dim }}>?</b> para o resumo · aba MANUAL para a explicação inteira
                          </div>
                        </div>
                      </div>

                      <div style={{ width: "100%", height: 320, marginTop: 6 }}>
                        <ResponsiveContainer>
                          <LineChart data={dadosGraf} margin={{ top: 6, right: 18, left: 0, bottom: 4 }}>
                            <XAxis dataKey="label" tick={{ fill: T.faint, fontSize: 10, fontFamily: T.mono }}
                              minTickGap={60} axisLine={{ stroke: T.line }} tickLine={false} />
                            <YAxis tick={{ fill: T.faint, fontSize: 10, fontFamily: T.mono }}
                              axisLine={{ stroke: T.line }} tickLine={false}
                              tickFormatter={(v) => v.toFixed(btVisao === "acum" ? 0 : 1) + "%"} width={54} />
                            <Tooltip contentStyle={{ background: T.panelSoft, border: `1px solid ${T.line}`, fontFamily: T.mono, fontSize: 12 }}
                              labelStyle={{ color: T.dim }} formatter={(v) => (v == null ? "—" : v.toFixed(2) + "%")} />
                            <Legend wrapperStyle={{ fontFamily: T.mono, fontSize: 11.5 }} />
                            <ReferenceLine y={0} stroke={T.line} />
                            {validas.map((e) => (
                              /* grupo ◆: tracejado e com ponto em cada cesta. Ele mantém a
                                 cor do RESULTADOS para ser reconhecido, e essa cor pode
                                 coincidir com a de uma estratégia (o roxo da REVERSÃO). */
                              <Line key={e.id} type="monotone" dataKey={e.id} name={e.nome} stroke={e.cor}
                                dot={e.grupo ? { r: 2.8, strokeWidth: 0, fill: e.cor } : false}
                                strokeDasharray={e.grupo ? "7 3" : undefined}
                                strokeWidth={e.grupo ? 2.4 : btVisao === "acum" ? 2 : 1.3}
                                connectNulls={btVisao === "acum"} />
                            ))}
                          </LineChart>
                        </ResponsiveContainer>
                      </div>

                      <div style={{ overflowX: "auto", marginTop: 12 }}>
                        <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: T.mono, fontSize: 12 }}>
                          <thead>
                            <tr style={{ color: T.faint, fontSize: 10.5, letterSpacing: 1 }}>
                              {["ESTRATÉGIA", "RESULTADO", "MÉDIA/NOITE", "DESVIO", "% NOITES +", "PIOR", "MELHOR", "MAX DD", "NOITES OPERADAS", "SEM SINAL", "ATIVOS USADOS"].map((h, i) => (
                                <th key={h} style={{ textAlign: i === 0 ? "left" : "right", padding: "8px 10px", borderBottom: `1px solid ${T.line}`, whiteSpace: "nowrap" }}>{h}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {validas.map((e) => {
                              const st = e.res.stats;
                              return (
                                <tr key={e.id} className="rowhover">
                                  <td style={{ padding: "8px 10px", fontWeight: 700, color: e.cor, whiteSpace: "nowrap" }}>{e.nome}</td>
                                  <td style={{ padding: "8px 10px", textAlign: "right", fontWeight: 700, color: st.total >= 0 ? T.up : T.down }}>{fmtPct(st.total, 1)}</td>
                                  <td style={{ padding: "8px 10px", textAlign: "right", color: st.media >= 0 ? T.up : T.down }}>{fmtPct(st.media, 3)}</td>
                                  <td style={{ padding: "8px 10px", textAlign: "right", color: T.dim }}>{fmtPct(st.dp, 2)}</td>
                                  <td style={{ padding: "8px 10px", textAlign: "right", color: T.dim }}>{fmtPct(st.posPct, 0)}</td>
                                  <td style={{ padding: "8px 10px", textAlign: "right", color: T.down }}>{fmtPct(st.pior, 2)}</td>
                                  <td style={{ padding: "8px 10px", textAlign: "right", color: T.up }}>{fmtPct(st.melhor, 2)}</td>
                                  <td style={{ padding: "8px 10px", textAlign: "right", color: T.down }}>{fmtPct(st.mdd, 1)}</td>
                                  <td style={{ padding: "8px 10px", textAlign: "right", color: T.faint }}>{st.n}</td>
                                  <td style={{ padding: "8px 10px", textAlign: "right", color: st.semOperar > 0 ? T.amber : T.faint }}>
                                    {st.semOperar > 0 ? st.semOperar : "—"}
                                  </td>
                                  <td style={{ padding: "8px 10px", textAlign: "right", color: T.faint }}>{st.nAtivos}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      <div style={{ fontSize: 12.5, color: T.dim, lineHeight: 1.6, marginTop: 10, paddingTop: 10, borderTop: `1px solid ${T.line}` }}>
                        No período testado, <b style={{ color: vencedora.cor }}>{vencedora.nome}</b> entregou o maior resultado
                        ({fmtPct(vencedora.res.stats.total, 1)}). Um período só não decide a questão: rode outros
                        recortes antes de mudar como você opera.
                        {validas.some((e) => e.res.stats.semOperar > 0) && (
                          <> Atenção ao comparar: estratégias com noites <b style={{ color: T.amber }}>sem sinal</b> operaram
                          menos vezes, então o resultado total delas vem de menos apostas. Olhe também a MÉDIA/NOITE,
                          que não depende de quantas noites houve.</>
                        )}
                        {validas.some((e) => e.grupo) && (
                          <> Nos grupos ◆, SEM SINAL são os pregões sem cesta entre a primeira e a última lançada.</>
                        )}
                        {validas.some((e) => e.res.stats.n < 20) && (
                          <> <b style={{ color: T.amber }}>Amostra curta:</b> com menos de 20 noites, uma noite boa ou
                          ruim decide o placar — use o recorte para comparar, não para concluir.</>
                        )}
                      </div>

                      {/* contribuição por ativo */}
                      <div style={{ marginTop: 20 }}>
                        <div style={{ fontWeight: 650, fontSize: 14, marginBottom: 4 }}>Contribuição de cada ativo</div>
                        <div style={{ fontSize: 11.5, color: T.faint, lineHeight: 1.6, marginBottom: 12 }}>
                          O primeiro número é quanto o papel somou ou tirou do resultado, em pontos
                          percentuais — com base fixa toda noite vale o mesmo, e a soma de todos bate
                          exatamente com o resultado. O número depois do papel (ex.: 12n) é em quantas
                          noites ele entrou. O último, em cinza, é a fatia do resultado que veio dele.
                          Nos grupos ◆, cada papel pesa o que você de fato investiu nele na noite.
                          O <b style={{ color: T.down }}>▼</b> depois do papel é a liquidez dele HOJE
                          ({fmtDate(refTs)}): quem aparece marcado passava no piso na noite em que foi
                          escolhido e não passa mais, então aquele resultado não está à sua disposição
                          agora. <b style={{ color: T.down }}>▼ sem negócio</b> é papel que saiu da base
                          (fusão sem emenda possível, fechamento de capital, suspensão).
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: `repeat(${Math.min(validas.length, 3)}, minmax(0,1fr))`, gap: 16 }}>
                          {validas.map((e) => {
                            const lista = e.res.porAtivo;
                            const maiorAbs = Math.max(...lista.map((x) => Math.abs(x.contrib)), 1e-9);
                            const aberto = btAtivoAberto === e.id;
                            const mostrar = aberto ? lista : lista.slice(0, 12);
                            return (
                              <div key={e.id} style={{ border: `1px solid ${T.line}`, borderRadius: 8, padding: "10px 12px" }}>
                                <div style={{ fontFamily: T.mono, fontSize: 11.5, color: e.cor, fontWeight: 700 }}>
                                  {e.nome}
                                </div>
                                <div style={{
                                  fontFamily: T.mono, fontSize: 11, marginTop: 3, marginBottom: 9,
                                  paddingBottom: 7, borderBottom: `1px solid ${T.line}`,
                                  color: e.res.stats.total >= 0 ? T.up : T.down,
                                }}>
                                  resultado {e.grupo ? "do grupo" : "da estratégia"}: {fmtPct(e.res.stats.total, 2)}
                                </div>
                                {e.res.stats.total <= 0.0001 && (
                                  <div style={{ fontSize: 10.5, color: T.faint, lineHeight: 1.5, marginBottom: 9 }}>
                                    Sem coluna de participação: com resultado zerado ou negativo,
                                    dividir a contribuição pelo total não produz número interpretável.
                                    Os valores abaixo continuam válidos, em pontos percentuais.
                                  </div>
                                )}
                                {mostrar.map((x) => {
                                  /* v28 — liquidez de HOJE ao lado do papel. O piso do backtest é
                                     medido na noite da compra; sem este marcador, papel que secou
                                     depois continuava figurando como se fosse operável. */
                                  const liqHoje = liqRef.get(x.ativo);
                                  const morto = liqHoje == null;
                                  const seco = !morto && liqHoje < minVolMM * 1e6;
                                  return (
                                  <div key={x.ativo} style={{ marginBottom: 7 }}>
                                    <div style={{ display: "flex", alignItems: "baseline", gap: 8, fontFamily: T.mono, fontSize: 11.5, marginBottom: 3 }}>
                                      <span style={{ color: T.text, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
                                        {x.ativo}
                                        <span style={{ color: T.faint, marginLeft: 5 }} title="noites em que este papel foi operado">{x.vezes}n</span>
                                        {(morto || seco) && (
                                          <span style={{ color: T.down, marginLeft: 5 }}
                                            title={morto
                                              ? `sem negócio na base em ${fmtDate(refTs)} — papel fora do mercado, este resultado não se repete`
                                              : `liquidez hoje: R$ ${fmtBRL(liqHoje / 1e6)} MM de volume médio em 20 pregões (10% de maior volume descartados), abaixo do piso de R$ ${fmtBRL(minVolMM)} MM`}>
                                            ▼{morto ? " sem negócio" : ` ${fmtBRL(liqHoje / 1e6)}`}
                                          </span>
                                        )}
                                      </span>
                                      <span style={{ color: x.contrib >= 0 ? T.up : T.down, textAlign: "right" }}
                                        title="quanto este papel somou ou tirou do resultado, em pontos percentuais">
                                        {fmtPct(x.contrib, 2)}
                                      </span>
                                      {x.share != null && (
                                        <span style={{ color: T.faint, textAlign: "right", minWidth: 46 }}
                                          title="fatia do resultado total da estratégia que veio deste papel">
                                          {(x.share * 100).toFixed(1)}%
                                        </span>
                                      )}
                                    </div>
                                    <div style={{ height: 4, background: T.line, borderRadius: 2, overflow: "hidden" }}>
                                      <div style={{
                                        width: `${(Math.abs(x.contrib) / maiorAbs) * 100}%`, height: "100%",
                                        background: x.contrib >= 0 ? T.up : T.down,
                                      }} />
                                    </div>
                                  </div>
                                  );
                                })}
                                {(() => {
                                  /* v28 — quanto do resultado está preso em papel que hoje não dá
                                     para operar. É a conta que diz se o número do topo do cartão
                                     ainda está ao seu alcance. */
                                  let nMortos = 0, nSecos = 0, cMortos = 0, cSecos = 0;
                                  for (const x of lista) {
                                    const v = liqRef.get(x.ativo);
                                    if (v == null) { nMortos++; cMortos += x.contrib ?? 0; }
                                    else if (v < minVolMM * 1e6) { nSecos++; cSecos += x.contrib ?? 0; }
                                  }
                                  if (nMortos + nSecos === 0) return null;
                                  const partes = [];
                                  if (nSecos) partes.push(`${nSecos} abaixo do piso hoje (${fmtPct(cSecos, 2)})`);
                                  if (nMortos) partes.push(`${nMortos} sem negócio hoje (${fmtPct(cMortos, 2)})`);
                                  return (
                                    <div style={{
                                      fontFamily: T.mono, fontSize: 10.5, color: T.down, lineHeight: 1.5,
                                      marginTop: 8, paddingTop: 7, borderTop: `1px solid ${T.line}`,
                                    }}
                                      title="pontos percentuais do resultado da estratégia que vieram de papel que hoje não passa no piso de liquidez ou não negocia mais">
                                      ▼ {partes.join(" · ")} — de {fmtPct(e.res.stats.total, 2)}
                                    </div>
                                  );
                                })()}
                                {lista.length > 12 && (
                                  <button onClick={() => setBtAtivoAberto(aberto ? null : e.id)}
                                    style={{ ...btnStyle, width: "100%", marginTop: 4, fontSize: 11 }}>
                                    {aberto ? "mostrar só os 12 maiores" : `ver todos os ${lista.length}`}
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </>
                  );
                })()}
              </section>

              {/* gestor de benchmarks */}
              <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: "16px 18px", marginBottom: 20 }}>
                <div style={{ fontWeight: 650, fontSize: 15, marginBottom: 4 }}>Benchmarks personalizados</div>
                <div style={{ fontSize: 12, color: T.faint, marginBottom: 12, lineHeight: 1.6 }}>
                  Planilha (.xlsx/.xls/.csv) com duas colunas: <b style={{ color: T.dim }}>data</b> e <b style={{ color: T.dim }}>resultado do dia</b> (com ou sem símbolo de %).
                  Dê um nome, e o benchmark fica salvo na lista para usar nos gráficos e no mês a mês.
                </div>
                <BmUploader onAdd={addBenchmark} />
                {bmMsg && <div style={{ fontFamily: T.mono, fontSize: 12, color: T.up, marginTop: 8 }}>{bmMsg}</div>}
                {customBms.length > 0 && (
                  <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 6 }}>
                    {customBms.map((b) => (
                      <BmRow key={b.id} bm={b} onRename={renameBenchmark} onRemove={removeBenchmark} />
                    ))}
                  </div>
                )}
              </section>

              {/* carteira */}
              {/* ============================================================
                  v18 — A SEGUNDA JANELA DE GRÁFICO SAIU DAQUI

                  Esta aba tinha dois gráficos: o backtest das estratégias e,
                  logo abaixo, um segundo painel com a "carteira analisada" em
                  eixo próprio. Comparar o overnight padrão com as estratégias
                  exigia olhar de um gráfico para o outro, com escalas e
                  períodos diferentes — ou seja, a principal comparação que a
                  aba deveria permitir era justamente a que ela não permitia.

                  A cesta padrão agora é uma série do gráfico de cima, com o
                  mesmo eixo e o mesmo recorte. Ela é editada em RESULTADOS,
                  que é onde ela significa alguma coisa; aqui ela só é lida.
                  A carteira livre por valores continua em MÊS A MÊS.
                  ============================================================ */}
              <div style={{ fontFamily: T.mono, fontSize: 11.5, color: T.faint, marginTop: -6 }}>
                A cesta do <b style={{ color: T.dim }}>Overnight padrão</b> é definida na aba
                RESULTADOS e entra no gráfico acima como mais uma série.
              </div>
            </>
          );
        })()}

        {/* ======================= ABA MÊS A MÊS ======================= */}
        {/* ===================================================================
            v19 — ABA MANUAL
            Onze séries no mesmo gráfico e nenhum lugar dizendo o que cada uma
            é. As cinco do motor de placar tinham `resumo`/`explica` escondidos
            dentro da aba SINAIS DO DIA; MIX, Consenso, Overnight padrão, MÉDIA,
            APARADA e REVERSÃO (v13) não tinham explicação em lugar nenhum.
            =================================================================== */}
        {/* =====================================================================
            v35 — ABA CONFIGURAÇÕES
            Os números que valem para o app inteiro, num lugar só, e a lista do
            que aparece no COMPARAR e no MÊS A MÊS. Tudo grava na hora e segue
            para os outros aparelhos pela nuvem.
            ===================================================================== */}
        {!booting && tab === "config" && (() => {
          const cartao = { background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, padding: "16px 18px", marginBottom: 16 };
          const titulo = (t, sub) => (
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontWeight: 650, fontSize: 15 }}>{t}</div>
              {sub && <div style={{ fontSize: 12, color: T.faint, marginTop: 3, lineHeight: 1.55 }}>{sub}</div>}
            </div>
          );
          const grade = { display: "flex", flexWrap: "wrap", gap: "16px 30px", alignItems: "flex-start" };
          const campo = (rot, dica, el) => (
            <div style={{ minWidth: 200, maxWidth: 300 }}>
              <div style={{ fontSize: 10.5, letterSpacing: 1.4, textTransform: "uppercase", color: T.faint, fontFamily: T.mono, marginBottom: 5 }}>{rot}</div>
              {el}
              {dica && <div style={{ fontSize: 11, color: T.faint, marginTop: 5, lineHeight: 1.5 }}>{dica}</div>}
            </div>
          );
          const numCfg = (k, sufixo, largura) => (
            <CampoCfg valor={cfg[k]} sufixo={sufixo} largura={largura}
              onCommit={(v) => mudarCfg(normalizarCfg({ ...cfg, [k]: v }))} />
          );
          const botaoAjuda = (id, rot = "por quê?") => (
            <button onClick={() => setCfgAjuda(cfgAjuda === id ? null : id)}
              style={{ ...btnStyle, padding: "4px 10px", fontSize: 11.5, color: cfgAjuda === id ? T.amber : T.dim }}>
              {cfgAjuda === id ? "fechar" : rot}
            </button>
          );
          const caixaAjuda = (id, conteudo) => cfgAjuda === id && (
            <div style={{
              fontSize: 12.5, color: T.dim, lineHeight: 1.65, marginTop: 12, padding: "11px 13px",
              background: T.panelSoft, border: `1px solid ${T.line}`, borderRadius: 8,
            }}>{conteudo}</div>
          );
          /* séries que podem aparecer nas listas de comparação */
          const SERIES = [
            ["Referências", [
              { id: "cesta_padrao", nome: "Overnight padrão (cesta)", cor: "#E8E8E8", guia: "cesta_padrao" },
              { id: "grupos", nome: "Grupos do RESULTADOS (◆)", cor: T.dim, guia: null },
              { id: "n_mix_nr_fixo", nome: "MIX sem repetir · sem termômetro", cor: COR_MIX_NR_FIXO, guia: "n_mix_nr_fixo" },
            ]],
            ["Combinações", [
              { id: "n_mix", nome: "MIX", cor: "#06D6A0", guia: "n_mix" },
              { id: "n_mix_nr", nome: "MIX sem repetir", cor: COR_MIX_NR, guia: "n_mix_nr" },
              { id: "n_consenso", nome: "Consenso Cruzado", cor: "#FFD166", guia: "n_consenso" },
            ]],
            ["As oito do júri do MIX", ESTRATEGIAS.map((e) => ({ id: "n_" + e.id, nome: e.nome, cor: e.cor, guia: "n_" + e.id }))],
            ["Motor de janela", [
              { id: "media", nome: "Escolha pela MÉDIA", cor: T.amber, guia: "media" },
              { id: "aparada", nome: "Escolha pela MÉDIA APARADA", cor: "#4CC9F0", guia: "aparada" },
              { id: "reversao", nome: "Queda Forte no Fundo", cor: "#C77DFF", guia: "reversao" },
            ]],
          ];
          const nOcultas = SERIES.reduce((a, [, l]) => a + l.filter((x) => ocultos.has(x.id)).length, 0);
          const definirOcultos = (ids) => {
            const n = new Set(ids);
            setOcultos(n);
            window.storage.set("ovr3:ocultos", JSON.stringify(Array.from(n))).catch(() => {});
          };
          return (
            <div style={{ maxWidth: 1080 }}>
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontFamily: T.mono, fontSize: 10.5, letterSpacing: 2, color: T.amber, opacity: .85 }}>CONFIGURAÇÕES</div>
                <h2 style={{ margin: "4px 0 6px", fontSize: 19, fontWeight: 650 }}>O que vale para o app inteiro</h2>
                <div style={{ fontSize: 12.5, color: T.dim, lineHeight: 1.65 }}>
                  Cada número grava ao sair do campo e segue para os outros aparelhos pela nuvem. Depois de
                  mudar algo aqui, as listas do OPERAR se refazem sozinhas; no COMPARAR, aperte
                  “rodar comparação” de novo.
                </div>
              </div>

              {/* ---------- operação ---------- */}
              <section style={cartao}>
                {titulo("Operação", "Valem para todas as estratégias, em todos os pregões do backtest.")}
                <div style={grade}>
                  {campo("Volume mínimo (R$ MM)",
                    <>Média de 20 pregões, sem os 10% de maior volume. Hoje{" "}
                      <b style={{ color: elegiveis.n < 20 ? T.amber : T.dim }}>{elegiveis.n} {elegiveis.n === 1 ? "ativo passa" : "ativos passam"}</b>
                      {elegiveis.ts != null ? ` (${fmtDate(elegiveis.ts)})` : ""}.</>,
                    <CampoCfg valor={minVolMM} sufixo="MM" onCommit={(v) => aplicarMinVol(v)} />)}
                  {campo("Taxa por operação (%)",
                    "Compra + venda juntas, descontada uma vez por noite operada. Todo resultado do app sai líquido dela.",
                    numCfg("taxa", "%"))}
                  {campo("Preço mínimo (R$)",
                    "Corta papel de centavo, onde um centavo de variação é 2%.",
                    numCfg("precoMin", "R$"))}
                  {campo("Impacto máximo (% do volume)",
                    "Teto da ordem sobre o volume médio do papel: entra na alocação e no aviso de ordem grande.",
                    numCfg("impacto", "%"))}
                </div>
              </section>

              {/* ---------- MIX ---------- */}
              <section style={cartao}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
                  {titulo("MIX · termômetro",
                    "O termômetro decide quantos papéis o MIX leva em cada noite: mais depois de dia de queda do mercado.")}
                  {botaoAjuda("mix")}
                </div>
                <div style={grade}>
                  {campo("Papéis por estratégia",
                    "Quantos papéis cada uma das oito vota. Vale também no COMPARAR e no SINAIS DO DIA.",
                    numCfg("topN", "papéis", 90))}
                  {campo("Papéis em dia de queda",
                    `Quando mais de ${cfg.limiar}% dos papéis líquidos fecharam em queda.`,
                    numCfg("queda", "papéis", 90))}
                  {campo("Papéis nos outros dias",
                    "Também é o tamanho da lista do Consenso Cruzado no OPERAR.",
                    numCfg("normal", "papéis", 90))}
                  {campo("Dia de queda: mais de",
                    "dos papéis líquidos (volume médio acima de R$ 5 MM) fechando em queda — a mesma conta do termômetro.",
                    numCfg("limiar", "%", 90))}
                </div>
                {caixaAjuda("mix", <>
                  <div style={{ marginBottom: 8 }}>
                    <b style={{ color: T.text }}>Por que o termômetro.</b> Depois de dia de queda do mercado, os cinco
                    primeiros do MIX costumam pagar bem (0,20% a 0,27% por noite); depois de dia de alta, só o primeiro
                    passa de 0,1%. Por isso 5 papéis em dia de queda e 3 nos outros: mais dinheiro nas noites que pagam
                    mais.
                  </div>
                  <div style={{ marginBottom: 8 }}>
                    <b style={{ color: T.text }}>Quem entra primeiro.</b> O MIX põe na frente os papéis apontados ao mesmo
                    tempo pelas duas famílias de estratégia (REVERSÃO e HÁBITO), depois os que têm mais votos, depois os de
                    melhor nota — e fica com os primeiros até completar o número de papéis da noite.
                  </div>
                  <div style={{ marginBottom: 6 }}>
                    <b style={{ color: T.text }}>Backtest</b> (810 noites, jun/2023 a set/2026, MIX sem repetir, líquido da
                    taxa, piso 40 MM, R$ 10 mil por papel):
                  </div>
                  <div style={{ fontFamily: T.mono, fontSize: 12, lineHeight: 1.75, marginBottom: 8, overflowX: "auto", whiteSpace: "nowrap" }}>
                    sempre 3 papéis · 0,159%/noite · R$ 47/noite · tombo −10,5%<br />
                    5 em dia de queda, 3 nos outros · 0,162%/noite · R$ 70/noite · tombo −8,0%
                  </div>
                  <div>
                    A série “MIX sem repetir · sem termômetro” no COMPARAR acompanha essa diferença daqui para a frente.
                  </div>
                </>)}
              </section>

              {/* ---------- séries no COMPARAR / MÊS A MÊS ---------- */}
              <section style={cartao}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
                  {titulo("Estratégias no COMPARAR e no MÊS A MÊS",
                    "Desmarque o que você não quer ver nas listas de comparação. Esconder não tira nada do cálculo: as oito continuam votando no MIX e o backtest continua rodando todas.")}
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button onClick={() => definirOcultos([])} disabled={nOcultas === 0}
                      style={{ ...btnStyle, padding: "6px 11px", fontSize: 12 }}>mostrar todas</button>
                    <button onClick={() => definirOcultos([...ocultos, "media", "aparada", "reversao"])}
                      style={{ ...btnStyle, padding: "6px 11px", fontSize: 12 }}>esconder o motor de janela</button>
                  </div>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "14px 24px" }}>
                  {SERIES.map(([grupo, lista]) => (
                    <div key={grupo}>
                      <div style={{ fontFamily: T.mono, fontSize: 10, letterSpacing: 1.4, textTransform: "uppercase", color: T.amber, opacity: .8, marginBottom: 7 }}>
                        {grupo}
                      </div>
                      {lista.map((x) => {
                        const visivel = !ocultos.has(x.id);
                        return (
                          <div key={x.id} style={{ display: "flex", alignItems: "center", gap: 6, padding: "4px 0" }}>
                            {/* o "?" fica fora do <label>, como no COMPARAR */}
                            <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 13, color: visivel ? T.text : T.faint, userSelect: "none" }}>
                              <input type="checkbox" checked={visivel} onChange={() => alternarOculto(x.id)}
                                style={{ width: 17, height: 17, accentColor: x.cor, cursor: "pointer" }} />
                              <span style={{ width: 10, height: 10, borderRadius: 2, background: x.cor, display: "inline-block", opacity: visivel ? 1 : .35 }} />
                              {x.nome}
                            </label>
                            {x.guia && <AjudaEstrategia id={x.guia} nomeExibido={x.nome} cor={x.cor} aoAbrirManual={abrirManual} />}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
                <div style={{ fontSize: 11.5, color: T.faint, marginTop: 12, lineHeight: 1.6 }}>
                  {nOcultas === 0 ? "Nada escondido." : `${nOcultas} ${nOcultas === 1 ? "série escondida" : "séries escondidas"}.`}{" "}
                  O OPERAR não muda: lá você escolhe o que seguir em “Quais estratégias você vai seguir”.
                </div>
              </section>

              {/* ---------- motor de janela ---------- */}
              <section style={cartao}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
                  {titulo("Ranking e motor de janela",
                    "Quantos pregões para trás entram na conta da tabela RANKING E ALOCAÇÃO e de duas estratégias.")}
                  {botaoAjuda("janela")}
                </div>
                <div style={grade}>
                  {campo("Janela (pregões)",
                    "Vale só para a tabela RANKING E ALOCAÇÃO do OPERAR e para a MÉDIA e a MÉDIA APARADA. As outras estratégias têm janela própria no indicador.",
                    numCfg("janela", "pregões", 90))}
                </div>
                {caixaAjuda("janela", <>
                  A janela não mexe no MIX nem nas oito estratégias que votam nele. No backtest (jun/2023 a set/2026,
                  6 papéis, janela de 10 pregões), a MÉDIA rendeu 0,06% por noite, a MÉDIA APARADA 0,08% e a Queda
                  Forte no Fundo 0,10% — abaixo de sete das oito do júri (0,12% a 0,23% por noite; a oitava, o Prêmio
                  Overnight, rende 0,075%). A MÉDIA e a MÉDIA APARADA são quase a mesma aposta (correlação 0,89). Se
                  não quiser vê-las nas comparações, use “esconder o motor de janela” acima.
                </>)}
              </section>

              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                <button onClick={() => mudarCfg({ ...CFG_PADRAO })} style={{ ...btnStyle }}>
                  voltar os números ao padrão
                </button>
                <span style={{ fontSize: 11.5, color: T.faint }}>
                  taxa 0,046% · preço mín. R$ 1 · impacto 0,1% · 6 papéis por estratégia · MIX com 5 papéis em dia de
                  queda e 3 nos outros (limiar de 50%) · janela 10.
                  O piso de liquidez não volta ao padrão: ele é decisão sua.
                </span>
              </div>
            </div>
          );
        })()}

        {!booting && tab === "readme" && (() => {
          const ORDEM = ["cesta_padrao", "media", "aparada", "reversao",
            "n_reversao", "n_fundorange", "n_premio", "n_placar", "n_panico",
            "n_teto", "n_elastico", "n_tracao", "n_consenso", "n_mix", "n_mix_nr", "n_mix_nr_fixo", "n_intraday"];

          const p = { fontSize: 13, color: T.dim, lineHeight: 1.75, marginBottom: 11 };
          const tab0 = { width: "100%", borderCollapse: "collapse", fontSize: 12.5, lineHeight: 1.55 };
          const th0 = { padding: "7px 10px", textAlign: "left", fontFamily: T.mono, fontSize: 10.5, letterSpacing: .6, color: T.faint, borderBottom: `1px solid ${T.line}`, verticalAlign: "bottom" };
          const td0 = { padding: "8px 10px", borderBottom: `1px solid ${T.line}`, color: T.dim, verticalAlign: "top" };
          const tdRot = { ...td0, color: T.faint, fontFamily: T.mono, fontSize: 11, whiteSpace: "nowrap" };
          const sub = { fontFamily: T.mono, fontSize: 10.5, letterSpacing: .8, color: T.amber, opacity: .85, margin: "14px 0 6px" };
          const linhaComp = (rot, ...cels) => (
            <tr key={rot}>
              <td style={tdRot}>{rot}</td>
              {cels.map((c, i) => <td key={i} style={td0}>{c}</td>)}
            </tr>
          );
          const B = ({ children }) => <b style={{ color: T.text }}>{children}</b>;
          const aberta = (id) => readmeAberto.includes(id) || (id === "fichas" && manualFoco != null);

          return (
            <div style={{ maxWidth: 1080 }}>
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontFamily: T.mono, fontSize: 10.5, letterSpacing: 2, color: T.amber, opacity: .85 }}>READ ME</div>
                <h2 style={{ margin: "4px 0 6px", fontSize: 19, fontWeight: 650 }}>O app inteiro, explicado</h2>
                <div style={{ fontSize: 13, color: T.dim, lineHeight: 1.7 }}>
                  Cada seção abre e fecha. Comece pela primeira se for a sua primeira vez; use as outras como
                  consulta quando um número na tela não fizer sentido. As comparações entre estratégias
                  parecidas (MIX × Placar Geral, Prêmio × MÉDIA, Queda Forte no Fundo × Reversão Clássica) ficam dentro da ficha de cada
                  uma, no campo <B>NÃO CONFUNDA</B>.
                </div>
              </div>

              {/* ======================= 1 ======================= */}
              <Dobra id="visao" titulo="1 · Como o app funciona, em um minuto"
                resumo="A operação, o ciclo de cada dia e onde fica cada coisa."
                aberta={aberta("visao")} onToggle={dobrar}>
                <div style={p}>
                  <B>A operação é uma só:</B> comprar no leilão de fechamento de um pregão e vender no leilão de
                  abertura do pregão seguinte. O resultado de uma noite é a abertura de amanhã dividida pelo
                  fechamento de hoje, menos 1, menos a taxa. Todo número do app nasce dessa conta.
                </div>
                <div style={p}>
                  <B>O ciclo de cada dia:</B> a base do COTAHIST chega → o app calcula os indicadores de cada papel →
                  corta quem está abaixo do piso de liquidez e do preço mínimo → cada estratégia ordena os que
                  sobraram e fica com os primeiros → o resultado aparece na abertura seguinte. Nenhuma escolha usa
                  informação do dia seguinte: a decisão de uma noite só vê pregões até aquele dia.
                </div>
                <div style={sub}>ONDE FICA CADA COISA</div>
                <div style={{ overflowX: "auto" }}>
                  <table style={tab0}><tbody>
                    {linhaComp("OPERAR", "O que fazer hoje: a carteira da noite pronta para virar ordem, e o ranking do dia com alocação.")}
                    {linhaComp("ESTRATÉGIAS", "Por que, e quanto rendeu: sinais do dia, backtest comparado, matriz mês a mês.")}
                    {linhaComp("RESULTADOS", "O que você de fato operou: grupos lançados por você, contra a cesta padrão.")}
                    {linhaComp("BASE", "Os dados crus: pregões por ativo, eventos descartados, upload e download da base.")}
                    {linhaComp("CONFIGURAÇÕES", "Os números que valem para o app inteiro — piso de liquidez, taxa, preço mínimo, impacto, papéis por estratégia, termômetro do MIX, janela do ranking — e quais séries aparecem no COMPARAR e no MÊS A MÊS.")}
                    {linhaComp("READ ME", "Esta aba.")}
                  </tbody></table>
                </div>
              </Dobra>

              {/* ======================= 2 ======================= */}
              <Dobra id="dados" titulo="2 · De onde vêm os dados"
                resumo="COTAHIST oficial, coleta diária no GitHub, cotação ao vivo, upload manual e os três filtros de qualidade."
                aberta={aberta("dados")} onToggle={dobrar}>
                <div style={p}>
                  <B>Fonte primária: o COTAHIST da própria B3</B> — o arquivo oficial de fechamento, com abertura,
                  máxima, mínima, fechamento, volume financeiro e quantidade de cada papel. Uma rotina diária no
                  GitHub (Actions → “Coleta diária COTAHIST”) baixa o arquivo, acumula tudo num JSON e publica no
                  repositório. O app lê esse JSON direto do GitHub, não do site: a base do dia entra sem precisar
                  republicar nada.
                </div>
                <div style={p}>
                  <B>O navegador guarda só configuração</B> — carteira, cesta padrão, grupos lançados, benchmarks,
                  quadros do mês a mês, os números de CONFIGURAÇÕES, as séries escondidas, ordem das colunas.
                  Preço nunca: a base vem da rede a cada abertura, então dois computadores seus mostram o mesmo
                  histórico.
                </div>
                <div style={p}>
                  <B>Cotação ao vivo</B> vem de outro caminho: uma função no Netlify que consulta o Yahoo, usada para
                  o pregão em andamento. Ela serve para você ver o preço agora; não vira pregão fechado no
                  histórico até o COTAHIST publicar o dia.
                </div>
                <div style={p}>
                  <B>Upload manual</B> (aba BASE) aceita o CSV consolidado, com 7 ou 8 colunas separadas por ponto e
                  vírgula. O merge não apaga nada: data nova entra, data que já existia é revisada se o arquivo
                  trouxer valor diferente. Lembre que o que o COTAHIST cobrir será sobrescrito na próxima
                  sincronização — o oficial ganha.
                </div>
                <div style={p}>
                  <B>Base atrasada</B> tem faixa vermelha no topo: o app compara o último pregão da base com o último
                  pregão que já deveria ter arquivo (calendário da B3 com feriados, publicação perto das 22h).
                  Para tapar um buraco: GitHub → Actions → Coleta diária COTAHIST → Run workflow → campo “Pregão
                  específico”.
                </div>
                <div style={sub}>OS TRÊS FILTROS DE QUALIDADE</div>
                <div style={{ overflowX: "auto" }}>
                  <table style={tab0}><tbody>
                    {linhaComp("furo de pregão",
                      "O calendário do mercado é a união das datas de todos os ativos. Se o pregão imediatamente anterior existe no calendário mas falta naquele papel, o overnight daquela noite não é calculado — senão um movimento de dois ou três dias entraria disfarçado de gap de uma noite. Na base de 27/08/2026 isso atinge 0,11% dos pares.")}
                    {linhaComp("evento societário",
                      "Gap acima de 20%, ou acima de 12% quando o NÍVEL de preço se desloca junto, é split, grupamento ou bonificação — não oportunidade. A noite inteira é descartada, e a aba BASE lista os casos para você conferir.")}
                    {linhaComp("emenda de ticker",
                      "Papel que trocou de código tem a série costurada, para o histórico não começar do zero: EMBJ3←EMBR3, BRAV3←RRRP3, AZZA3←ARZZ3, MBRF3←MRFG3, BHIA3←VIIA3, AXIA3←ELET3, AXIA6←ELET6, MOTV3←CCRO3, NATU3←NTCO3, ISAE4←TRPL4 e ALOS3←ALSO3. Todas conferidas na base: o fechamento do antecessor e a abertura do sucessor são contínuos (diferença entre −3,3% e +2,5%, sem pregão em comum). SOMA3 e BRFS3 ficam fora de propósito — entraram nas fusões por relação de troca, e emendar inventaria um gap de centenas de por cento.")}
                    {linhaComp("fora do universo",
                      "IBOV11 não entra em estratégia nenhuma: na base ele é o próprio índice, com abertura, máxima, mínima e fechamento iguais — não é papel que se compra no leilão. Continua visível na aba BASE.")}
                  </tbody></table>
                </div>
                <div style={{ ...p, marginTop: 11, marginBottom: 0 }}>
                  A emenda vale para o motor das estratégias e para a cesta; a aba BASE continua mostrando cada
                  ticker como ele é. Dá para desligar no seletor da aba BASE.
                </div>
              </Dobra>

              {/* ======================= 3 ======================= */}
              <Dobra id="liquidez" titulo="3 · O piso de liquidez e o preço mínimo"
                resumo="A regra mais dura do app: como a liquidez é medida, por que os dias de pico são descartados e o que o ▼ quer dizer."
                aberta={aberta("liquidez")} onToggle={dobrar}>
                <div style={p}>
                  O piso é um número só, em CONFIGURAÇÕES (e resumido no topo do OPERAR e das ESTRATÉGIAS), em R$
                  milhões — hoje <B>R$ {fmtBRL(minVolMM)} MM</B>. É a regra
                  mais dura do app: <B>nenhuma estratégia considera papel abaixo dele, em nenhum pregão do
                  backtest</B>. Todos os motores chamam a mesma função, então não existe papel que uma aba aceita e
                  outra recusa.
                </div>
                <div style={p}>
                  <B>Como a liquidez é medida:</B> média do volume financeiro dos últimos 20 pregões do mercado,
                  <B> descartando os 10% de pregões de maior volume</B> (2 dos 20). A poda é só no topo — dia fraco
                  continua contando, porque dia fraco é justamente o risco. O papel precisa ter negociado em pelo
                  menos metade da janela; com menos que isso ele não tem liquidez medida e não opera.
                </div>
                <div style={p}>
                  <B>Por que a poda existe:</B> sem ela, alguns dias de volume anormal — notícia, pump,
                  rebalanceamento de índice — levantavam a média exatamente na semana em que a estratégia ia
                  escolher o papel. Medido na base de 27/08/2026: RCSL4 foi escolhido 9 noites com média de
                  43,9 MM tendo hoje 4,2 MM; PLPL3, 19 noites. Com a poda, o universo elegível a 40 MM caiu de 81
                  para 75 papéis, e casos assim rarearam.
                </div>
                <div style={p}>
                  <B>O piso é medido na data da compra</B>, com a informação daquele dia — é a única forma honesta de
                  fazer backtest. A consequência é que papel que passava e secou depois continua no histórico. Por
                  isso, na contribuição por ativo, quem hoje não passaria aparece com <b style={{ color: T.down }}>▼</b>{" "}
                  e a liquidez de hoje ao lado, e o pé do cartão soma quantos pontos do resultado estão presos
                  nesses papéis.
                </div>
                <div style={p}>
                  <B>Escolha manual passa, mas fica marcada.</B> Cesta padrão e lançamento direto em grupo são sua
                  decisão, não do motor: o app não bloqueia, só sinaliza.
                </div>
                <div style={{ ...p, marginBottom: 0 }}>
                  <B>Preço mínimo</B> (CONFIGURAÇÕES) corta papel de centavo, onde um centavo de variação é 2%.
                  Vale para as oito do motor de placar, o Consenso e o MIX. E se num dia sobrarem menos de 8 papéis
                  elegíveis, o dia é pulado: com universo minúsculo, “estar no quarto superior” não significa nada.
                </div>
              </Dobra>

              {/* ======================= 4 ======================= */}
              <Dobra id="controles" titulo="4 · Os controles: o que cada um move"
                resumo="Mexer num controle e ver metade das curvas paradas é o desenho, não defeito."
                aberta={aberta("controles")} onToggle={dobrar}>
                <div style={p}>
                  Os números que valem para o app inteiro ficam numa aba só, CONFIGURAÇÕES. Cada um grava ao sair do
                  campo e segue para os outros aparelhos pela nuvem. Quase toda estratégia do motor de placar tem janela
                  própria dentro do indicador; por isso a “Janela (pregões)” move só o ranking do OPERAR e duas curvas
                  (MÉDIA e MÉDIA APARADA), e deixa as outras exatamente onde estavam.
                </div>
                <div style={sub}>ABA CONFIGURAÇÕES</div>
                <div style={{ overflowX: "auto" }}>
                  <table style={tab0}>
                    <thead><tr><th style={th0}>CONTROLE</th><th style={th0}>O QUE ELE MOVE</th></tr></thead>
                    <tbody>
                      {linhaComp("Volume mínimo (R$ MM)",
                        "Todas as estratégias, em todos os pregões. Só não vale para a cesta padrão e o lançamento manual, que são escolha sua e ficam marcados.")}
                      {linhaComp("Taxa por operação (%)",
                        "Todas, sem exceção. É o custo da ida e volta somado, descontado uma vez de cada noite operada, antes de qualquer outra conta.")}
                      {linhaComp("Preço mínimo (R$)",
                        "As oito do motor de placar, mais Consenso e MIX.")}
                      {linhaComp("Impacto máximo (% do volume)",
                        "O teto de quanto dá para comprar de cada papel sem mover o preço: entra na alocação da aba OPERAR e no aviso de ordem grande. Não muda escolha nenhuma.")}
                      {linhaComp("Papéis por estratégia",
                        "Quantos papéis cada estratégia compra por noite — e, nas oito do júri, quantos votos cada uma dá no MIX. Vale no OPERAR, no SINAIS DO DIA, no COMPARAR e no MÊS A MÊS, inclusive para as três do motor de janela. Não vale para a cesta padrão (que usa a sua lista) nem para o MIX (que usa o termômetro).")}
                      {linhaComp("Termômetro (dia de queda / outros dias / limiar)",
                        "Quantos papéis o MIX e o MIX sem repetir levam em cada noite. “Outros dias” é também o tamanho da lista do Consenso no OPERAR e o número fixo da régua “MIX sem repetir · sem termômetro”.")}
                      {linhaComp("Estratégias no COMPARAR e no MÊS A MÊS",
                        "Só o que aparece nas listas de comparação. Esconder não tira nada do cálculo: as oito continuam votando no MIX.")}
                      {linhaComp("Janela (pregões)",
                        "O ranking da aba OPERAR (média, média aparada e WIN) e duas estratégias do motor de janela: MÉDIA e MÉDIA APARADA. Mais nada.")}
                    </tbody>
                  </table>
                </div>
                <div style={sub}>NO TOPO DO OPERAR E DAS ESTRATÉGIAS</div>
                <div style={{ overflowX: "auto" }}>
                  <table style={tab0}>
                    <thead><tr><th style={th0}>CONTROLE</th><th style={th0}>O QUE ELE MOVE</th></tr></thead>
                    <tbody>
                      {linhaComp("Data de referência",
                        "O “hoje” do app: o dia cujas recomendações aparecem em OPERAR e SINAIS DO DIA, e a data em que a liquidez de cada papel é medida nas listas. Não se aplica ao RESULTADOS, onde cada lançamento carrega a própria data. Ao lado dela, a linha “valendo agora” resume o que está em CONFIGURAÇÕES.")}
                    </tbody>
                  </table>
                </div>
                <div style={sub}>CONTROLES DE ABA</div>
                <div style={{ overflowX: "auto" }}>
                  <table style={tab0}>
                    <thead><tr><th style={th0}>CONTROLE</th><th style={th0}>ONDE</th><th style={th0}>O QUE ELE MOVE</th></tr></thead>
                    <tbody>
                      {linhaComp("Período (de / até)", "COMPARAR e MÊS A MÊS",
                        "Só o recorte do que já foi calculado: a rodada cobre a base inteira. Depois de mudar algo em CONFIGURAÇÕES, aperte “rodar comparação” de novo — o gráfico fica congelado na última rodada de propósito, e um aviso aparece quando ela ficou velha.")}
                      {linhaComp("Top N e ordenar por", "OPERAR · RANKING E ALOCAÇÃO",
                        "Só a tabela do ranking e a alocação sugerida. Não mexe em estratégia nenhuma.")}
                      {linhaComp("Coluna BENCH / matriz mostra", "MÊS A MÊS",
                        "Só a leitura da matriz. Não muda resultado de estratégia nenhuma.")}
                      {linhaComp("Emenda de ticker", "BASE",
                        "O histórico dos papéis que trocaram de código, no motor das estratégias e na cesta.")}
                    </tbody>
                  </table>
                </div>
              </Dobra>

              {/* ======================= 5 ======================= */}
              <Dobra id="abas" titulo="5 · As abas, uma por uma"
                resumo="O que cada tela responde e o que você faz nela."
                aberta={aberta("abas")} onToggle={dobrar}>
                <div style={{ overflowX: "auto" }}>
                  <table style={tab0}><tbody>
                    {linhaComp("OPERAR · EXECUTAR",
                      "A carteira da noite, pronta para virar ordem. Você escolhe qual estratégia seguir, o termômetro diz quantos papéis o MIX leva hoje, o app converte valor em lotes, avisa quando a ordem é grande demais para o volume do papel e marca quem está abaixo do piso. Daqui sai o lançamento para o acompanhamento.")}
                    {linhaComp("OPERAR · RANKING E ALOCAÇÃO",
                      "O ranking do dia pelo motor de janela — média, média aparada e taxa de acerto na janela de CONFIGURAÇÕES — com a alocação sugerida por impacto. É a visão “tabela”, boa para conferir um papel específico.")}
                    {linhaComp("ESTRATÉGIAS · SINAIS DO DIA",
                      "O que cada estratégia aponta hoje, com o placar de cada papel e o motivo, o termômetro do pregão e o botão que roda o backtest de todas.")}
                    {linhaComp("ESTRATÉGIAS · COMPARAR",
                      "Todas as curvas no mesmo eixo e no mesmo período, a tabela de estatísticas, a contribuição de cada ativo (com o ▼ de liquidez de hoje), o gerenciador de benchmarks e a exportação das operações em Excel.")}
                    {linhaComp("ESTRATÉGIAS · MÊS A MÊS",
                      "A matriz ano × mês de qualquer fonte — a sua carteira ou qualquer estratégia — com quantos quadros você quiser empilhar.")}
                    {linhaComp("RESULTADOS",
                      "O que você operou de verdade: cada grupo lançado, com valor investido e preço de entrada, o realizado na abertura, e a comparação com a cesta padrão no mesmo período.")}
                    {linhaComp("BASE",
                      "Quantos pregões cada ativo tem, os eventos societários descartados, a lista de exclusões, o upload de CSV, o download do consolidado e o seletor da emenda de ticker.")}
                    {linhaComp("CONFIGURAÇÕES",
                      "Os números do app inteiro (seção 4) e a lista do que aparece para comparar. É o único lugar onde eles mudam; o resto do app só mostra o que está valendo.")}
                  </tbody></table>
                </div>
              </Dobra>

              {/* ======================= 6 ======================= */}
              <Dobra id="fichas" titulo="6 · Ficha de cada estratégia"
                resumo="Os dois motores, as famílias e a ficha completa das dezessete séries — incluindo com quem cada uma se confunde."
                aberta={aberta("fichas")} onToggle={dobrar}>
                <div style={p}>
                  Todas fazem a mesma operação: compram no fechamento e vendem na abertura seguinte, em peso
                  igual, com a taxa já descontada. O que muda entre elas é uma coisa só — <B>como escolhem o
                  papel</B>.
                </div>
                <div style={p}>
                  Existem <B>dois motores</B>. O <B>motor de janela</B> ordena os papéis por um número simples: a
                  MÉDIA e a MÉDIA APARADA usam o gap das noites dentro de uma janela de pregões que você escolhe; a
                  Queda Forte no Fundo usa uma regra fixa do próprio pregão. O <B>motor de placar</B> transforma cada
                  indicador em percentil do dia e soma com pesos: são as oito estratégias nomeadas, mais o Consenso e
                  o MIX, que não têm indicador próprio e trabalham em cima dos votos das outras. O Overnight padrão não é estratégia nenhuma — é a sua
                  cesta fixa, servindo de régua. O Leilão de Abertura é a única que opera o dia, não a noite.
                </div>
                <div style={p}>
                  As do motor de placar são catalogadas em <B>famílias</B>:{" "}
                  <b style={{ color: "#C77DFF" }}>REVERSÃO</b> (“apanhou agora”),{" "}
                  <b style={{ color: "#80ED99" }}>HÁBITO</b> (“sempre abre em alta”) e{" "}
                  <b style={{ color: "#FFB703" }}>MISTA</b>. A família importa porque a confirmação cruzada exige voto
                  de REVERSÃO <B>e</B> de HÁBITO — e o voto do Placar Geral, por ser MISTA, não serve para ela. O
                  Consenso só aceita papel confirmado; o MIX põe os confirmados na frente e completa as vagas com os
                  mais votados.
                </div>
                <div style={{ ...p, marginBottom: 14 }}>
                  Clique para abrir a ficha inteira. O campo <B>NÃO CONFUNDA</B> é onde cada estratégia é comparada
                  com as que se parecem com ela.
                </div>
                <div style={{ display: "grid", gap: 8 }}>
                  {ORDEM.map((id) => {
                    const g = GUIA_ESTRATEGIAS[id];
                    if (!g) return null;
                    const abertaFicha = manualFoco === id;
                    return (
                      <div key={id} id={"guia-" + id} style={{
                        borderTop: `1px solid ${abertaFicha ? g.cor : T.line}`,
                        borderRight: `1px solid ${abertaFicha ? g.cor : T.line}`,
                        borderBottom: `1px solid ${abertaFicha ? g.cor : T.line}`,
                        borderLeft: `3px solid ${g.cor}`,
                        borderRadius: 9, background: abertaFicha ? T.panelSoft : "transparent",
                        overflow: "hidden",
                      }}>
                        <button type="button"
                          onClick={() => setManualFoco(abertaFicha ? null : id)}
                          style={{
                            width: "100%", textAlign: "left", background: "transparent",
                            border: "none", padding: "11px 14px", cursor: "pointer", color: T.text,
                            fontFamily: T.sans, display: "block",
                          }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap" }}>
                            <span style={{ width: 10, height: 10, borderRadius: 2, background: g.cor, display: "inline-block" }} />
                            <b style={{ fontSize: 14 }}>{g.nome}</b>
                            <span style={{ fontFamily: T.mono, fontSize: 10, letterSpacing: .6, color: T.faint }}>
                              {g.grupo.toUpperCase()}
                            </span>
                            <span style={{ flex: 1 }} />
                            <span style={{ fontFamily: T.mono, fontSize: 15, color: T.faint, lineHeight: 1 }}>
                              {abertaFicha ? "−" : "+"}
                            </span>
                          </div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 8 }}>
                            {g.chaves.map((k) => (
                              <span key={k} style={{
                                fontFamily: T.mono, fontSize: 10.5, padding: "2px 7px", borderRadius: 20,
                                border: `1px solid ${T.line}`, color: T.dim, background: T.panel,
                              }}>{k}</span>
                            ))}
                          </div>
                          <div style={{ fontSize: 12.5, color: T.dim, lineHeight: 1.6, marginTop: 8 }}>{g.linha}</div>
                        </button>

                        {abertaFicha && (
                          <div style={{ padding: "0 14px 14px", display: "grid", gap: 10 }}>
                            {[
                              ["A PERGUNTA QUE ELA FAZ", g.pergunta],
                              ["COMO ESCOLHE", g.como],
                              ["QUE JANELA USA", g.janela],
                              ["QUANTOS PAPÉIS", g.quantos],
                              ["QUANDO NÃO OPERA", g.quandoPara],
                              ["NÃO CONFUNDA", g.naoConfunda],
                            ].filter(([, v]) => !!v).map(([rot, val]) => (
                              <div key={rot}>
                                <div style={{ fontFamily: T.mono, fontSize: 10, letterSpacing: .7, color: T.faint, marginBottom: 3 }}>{rot}</div>
                                <div style={{ fontSize: 13, color: T.dim, lineHeight: 1.65 }}>{val}</div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div style={{ ...p, marginTop: 14, marginBottom: 0 }}>
                  <B>Duas coisas valem para todas.</B> Nenhuma enxerga o futuro: a escolha de cada noite usa só os
                  pregões até aquele dia. E noite sem sinal é noite sem operação — quando uma estratégia não acha
                  ninguém, o capital fica parado e a curva anda reta; não é zero de resultado, é ausência de
                  operação.
                </div>
              </Dobra>

              {/* ======================= 7 ======================= */}
              <Dobra id="bench" titulo="7 · Benchmarks: como incluir e comparar"
                resumo="Renda fixa, qualquer ativo da base em dois modos, ou uma planilha sua."
                aberta={aberta("bench")} onToggle={dobrar}>
                <div style={sub}>OS TRÊS TIPOS</div>
                <div style={{ overflowX: "auto" }}>
                  <table style={tab0}><tbody>
                    {linhaComp("renda fixa",
                      "Você informa a taxa anual. O app converte na taxa mensal equivalente e compõe mês a mês; em mês cortado pelo período, rende proporcional aos pregões de dentro do recorte.")}
                    {linhaComp("ativo da base",
                      "Qualquer ticker — IBOV, BOVA11, um papel específico. Em dois modos, e a diferença é grande: “manter” é posição parada (uma compra no início, uma venda no fim, sem custo por pregão) e “comprar toda noite” é uma operação por pregão, que paga a taxa em cada uma.")}
                    {linhaComp("planilha sua",
                      "Arquivo .xlsx, .xls ou .csv com duas colunas: data e resultado do dia, com ou sem símbolo de %. Sobe na aba COMPARAR, em “Benchmarks personalizados”; você dá um nome e ele fica salvo neste navegador, aparecendo como opção nos gráficos e como chip no mês a mês. É o caminho para comparar com CDI, com a carteira de um fundo, ou com o seu próprio extrato.")}
                  </tbody></table>
                </div>
                <div style={{ ...p, marginTop: 12 }}>
                  <B>Onde eles aparecem:</B> como série no gráfico da aba COMPARAR, como coluna BENCH da matriz
                  mês a mês (valendo para todos os quadros) e como linha de comparação nos grupos do RESULTADOS.
                </div>
                <div style={{ ...p, marginBottom: 0 }}>
                  <B>Cuidado com a régua.</B> Estratégia overnight entra com o mesmo valor toda noite e tira o lucro
                  da mesa: a base é fixa e o acumulado é <B>soma</B>. Posição parada e renda fixa ficam investidas:
                  o acumulado é <B>juros compostos</B>. Comparar os dois números no mesmo gráfico é legítimo, desde
                  que você saiba que são operações diferentes — não é erro de conta.
                </div>
              </Dobra>

              {/* ======================= 8 ======================= */}
              <Dobra id="carteiras" titulo="8 · Carteira, cesta padrão e grupos de acompanhamento"
                resumo="As três formas de acompanhar resultado: simulada, régua fixa e o que você operou de verdade."
                aberta={aberta("carteiras")} onToggle={dobrar}>
                <div style={p}>
                  <B>1. A carteira (COMPARAR e MÊS A MÊS).</B> Uma lista de ativo + valor em R$, montada no editor no
                  topo dessas abas. Responde “e se eu comprasse esses papéis toda noite, com esses valores?”. O
                  peso de cada papel é o valor que você digitou, com o lote arredondado como na vida real — é a
                  única série do app que não usa peso igual. Fica salva no navegador.
                </div>
                <div style={p}>
                  <B>2. A cesta padrão (RESULTADOS).</B> A régua. Mesma ideia da carteira, mas com um papel
                  específico: é contra ela que todo grupo é comparado. A curva dela é reconstruída do COTAHIST em
                  qualquer intervalo que você pedir, sem depender de lançamento nenhum — estratégia que não bate a
                  cesta não vale o trabalho.
                </div>
                <div style={p}>
                  <B>3. Os grupos de acompanhamento (RESULTADOS).</B> Aqui não tem simulação: você lança o que
                  operou de fato — ativo, valor investido, preço de entrada — e o app calcula o realizado na
                  abertura seguinte, agrupado por noite. Ele marca com ▼ o papel que estava abaixo do piso no dia
                  do lançamento, mostra quanto do resultado veio de cada um e compara o grupo com a cesta padrão
                  no mesmo período. Dá para lançar direto da aba OPERAR, com um clique, ou manualmente.
                </div>
                <div style={{ ...p, marginBottom: 0 }}>
                  <B>Lote e impacto.</B> O lote padrão é 100, ajustável por ticker na aba RESULTADOS — importa porque
                  o arredondamento muda o peso efetivo de cada papel. O teto de impacto (CONFIGURAÇÕES) avisa quando o
                  valor que você quer pôr num papel é grande demais para o volume médio dele.
                </div>
              </Dobra>

              {/* ======================= 9 ======================= */}
              <Dobra id="mesames" titulo="9 · Mês a mês: como ler e como empilhar quadros"
                resumo="A matriz ano × mês, as quatro colunas e os quadros de qualquer estratégia."
                aberta={aberta("mesames")} onToggle={dobrar}>
                <div style={p}>
                  Cada linha é um ano, cada coluna um mês, e o número pintado é a métrica escolhida no próprio
                  quadro. À direita ficam os quatro acumulados do ano e a coluna MELHOR.
                </div>
                <div style={{ overflowX: "auto" }}>
                  <table style={tab0}><tbody>
                    {linhaComp("OVER", "O resultado da fonte do quadro: a carteira operando overnight, ou a estratégia escolhida, com a taxa já descontada.")}
                    {linhaComp("POS", "Manter posicionado nos mesmos ativos e proporções, sem operar. Só existe para a carteira — numa estratégia cuja lista muda toda noite, “manter os mesmos ativos” não quer dizer nada, e a coluna fica vazia de propósito.")}
                    {linhaComp("BENCH", "O benchmark escolhido no topo da aba, aplicado sobre o mesmo calendário de noites.")}
                    {linhaComp(benchLabel, "Manter o total no índice, no mesmo período.")}
                  </tbody></table>
                </div>
                <div style={{ ...p, marginTop: 12 }}>
                  <B>Vários quadros.</B> O botão “adicionar quadro” empilha quantas matrizes você quiser, e cada uma
                  escolhe a fonte: a carteira ou qualquer estratégia do app, inclusive as três do motor de janela.
                  As estratégias usam os números de CONFIGURAÇÕES (papéis por estratégia, termômetro, janela e
                  piso), os mesmos do gráfico do COMPARAR. Série escondida em CONFIGURAÇÕES não aparece na lista de
                  fontes. Os quadros ficam salvos neste navegador.
                </div>
                <div style={p}>
                  <B>Período e benchmark são únicos</B> para todos os quadros. Isso é de propósito: quadros com
                  períodos ou réguas diferentes não podem ser lidos um ao lado do outro.
                </div>
                <div style={{ ...p, marginBottom: 0 }}>
                  <B>A noite conta no dia da venda</B> (a abertura), que é o dia em que o índice e a posição parada
                  também se mexem — é o que mantém as quatro colunas no mesmo calendário. Mês em branco numa
                  estratégia é mês sem sinal, não mês com resultado zero: as de regime, como o Pânico e o
                  Consenso, passam meses inteiros assim. Cada quadro tem o próprio botão de extrair imagem.
                </div>
              </Dobra>

              {/* ======================= 10 ======================= */}
              <Dobra id="export" titulo="10 · O que dá para exportar"
                resumo="A base em CSV, o quadro em imagem e as operações, uma por uma, em Excel."
                aberta={aberta("export")} onToggle={dobrar}>
                <div style={p}>
                  <B>Base consolidada (aba BASE).</B> CSV com a base inteira: ativo, data, abertura, máxima, mínima,
                  fechamento, volume financeiro e quantidade, ordenado por ativo e da data mais nova para a mais
                  antiga. É o arquivo que volta pelo upload, então serve de backup.
                </div>
                <div style={p}>
                  <B>Quadro mês a mês em imagem (aba MÊS A MÊS).</B> PNG da matriz como ela está na tela, com as
                  quatro colunas e o total. Cada quadro tem o seu botão.
                </div>
                <div style={p}>
                  <B>Operações em Excel (aba COMPARAR).</B> Uma planilha com <B>uma aba por estratégia</B> mais uma aba
                  RESUMO. Cada linha é uma compra: a data da compra e a da venda, o papel, a posição dele na lista
                  daquela noite (TOP 1, 2, 3…), o OHLC do dia da compra, o volume financeiro do dia, a liquidez
                  podada de 20 pregões, a abertura da venda, o resultado líquido da noite, o gap bruto, a variação
                  do dia, o gap da noite anterior, IBS, RSI 14, posição nas faixas de 20 e 60 pregões, a taxa de
                  acerto overnight em 60 noites, o placar que a estratégia deu ao papel, quantos votos ele teve
                  (no MIX e no Consenso), quantos papéis o termômetro mandou, quantos a noite teve e o resultado
                  da noite inteira. Os
                  percentuais já vão formatados como % — dá para somar e filtrar direto no Excel.
                </div>
                <div style={p}>
                  <B>Relatório de IR em Excel ou PDF (aba RESULTADOS).</B> Por grupo, no mês da venda: cada operação
                  com compra, quantidade e venda pelos preços do COTAHIST, a apuração do mês e o DARF (código 6015,
                  vencimento, valor). O Excel traz também a apuração como a Receita enxerga, o quadro para a declaração
                  anual e as premissas. Detalhes na seção 13.
                </div>
                <div style={{ ...p, marginBottom: 0 }}>
                  As linhas exportadas são refeitas pelo mesmo motor do backtest — mesmo filtro de liquidez, mesma
                  ordenação, mesmo limite de papéis. São as mesmas operações do gráfico, não uma reconstrução
                  aproximada: se um dia os dois divergirem, é defeito de um dos lados e a planilha serve de prova.
                </div>
              </Dobra>

              {/* ======================= 11 ======================= */}
              <Dobra id="numeros" titulo="11 · Como ler os números"
                resumo="Cobertura, média por noite, tombo máximo, contribuição por ativo e por que participação às vezes não aparece."
                aberta={aberta("numeros")} onToggle={dobrar}>
                <div style={{ overflowX: "auto" }}>
                  <table style={tab0}><tbody>
                    {linhaComp("RESULTADO (total)",
                      "Soma dos resultados das noites operadas, com base fixa. Não é rentabilidade composta: o modelo é entrar com o mesmo valor toda noite e tirar o lucro.")}
                    {linhaComp("MÉDIA/NOITE",
                      "O número que permite comparar estratégias que operam quantidades diferentes de noites. Estratégia que opera 10 vezes no ano e outra que opera 240 não se comparam pelo total.")}
                    {linhaComp("COBERTURA · SEM SINAL",
                      "Em que fatia das noites do período a estratégia realmente operou. É a primeira coluna a olhar antes de se impressionar com um total.")}
                    {linhaComp("TOMBO MÁXIMO (MDD)",
                      "A maior queda do topo até o fundo da curva acumulada, em pontos percentuais da base fixa. Mede o pior momento que você teria atravessado.")}
                    {linhaComp("SHARPE",
                      "Média por noite dividida pelo desvio padrão, anualizado. Serve para ordenar risco/retorno entre as estratégias do app; não é comparável com Sharpe de fundo.")}
                    {linhaComp("ACERTO",
                      "Fatia das noites com resultado positivo. Não decide nada sozinho: acerto alto com uma noite catastrófica pode render menos que acerto médio e regular.")}
                    {linhaComp("CONTRIBUIÇÃO POR ATIVO",
                      "Quanto cada papel somou ou tirou do resultado, em pontos percentuais. Com peso igual toda noite, a soma de todos fecha exatamente com o total da estratégia — se não fechar, é bug.")}
                    {linhaComp("PARTICIPAÇÃO (%)",
                      "A fatia do resultado que veio de cada papel. Só aparece quando o total é positivo: dividir contribuição por um total negativo produz número absurdo (+3% sobre −1% daria −300%).")}
                    {linhaComp("▼ no nome do papel",
                      "A liquidez dele HOJE está abaixo do piso, ou ele não negocia mais. O resultado histórico continua válido; o que ele não é mais é repetível.")}
                    {linhaComp("AMOSTRA CURTA",
                      "Com menos de 20 noites, uma noite boa ou ruim decide o placar. O app avisa; use o recorte para comparar, não para concluir.")}
                    {linhaComp("CORRELAÇÃO",
                      "Na tabela do backtest do SINAIS DO DIA: quais das oito estratégias andam juntas. Duas estratégias muito correlacionadas não diversificam nada, mesmo que as duas sejam boas.")}
                  </tbody></table>
                </div>
              </Dobra>

              {/* ======================= 12 ======================= */}
              <Dobra id="limites" titulo="12 · Limites, riscos e o que o app não faz"
                resumo="Leia antes de mudar como você opera por causa de um número daqui."
                aberta={aberta("limites")} onToggle={dobrar}>
                <div style={p}>
                  <B>Backtest é passado, e o passado tem papéis que morreram.</B> O histórico inclui ações que hoje
                  não negociam — fusão, fechamento de capital, recuperação judicial. Elas passavam no piso na
                  época e por isso continuam no resultado. Olhe sempre o ▼ e o rodapé do cartão de contribuição
                  antes de tratar o total como algo que você conseguiria repetir hoje.
                </div>
                <div style={p}>
                  <B>Preço de leilão não é preço garantido.</B> Todo o app assume execução no preço do leilão de
                  fechamento e no do leilão de abertura. Entrar um pouco pior come a margem, e nas estratégias de
                  margem fina isso é fatal: no Leilão de Abertura, a margem é 0,266% por dia e entrar 0,3% acima
                  do preço do leilão já a deixa negativa.
                </div>
                <div style={p}>
                  <B>Custos e imposto.</B> A taxa é um número que você informa e cobre a ida e a volta. Os resultados
                  das estratégias e dos grupos são antes do imposto de renda: o imposto só aparece no relatório de IR
                  (seção 13). Emolumentos discriminados e aluguel não entram em conta nenhuma.
                </div>
                <div style={p}>
                  <B>Sobreajuste.</B> São dezessete séries testadas no mesmo histórico; a melhor de um período não é a
                  melhor por mérito garantido. Rode recortes diferentes, olhe a cobertura e a correlação, e
                  desconfie de estratégia que só brilha num pedaço do gráfico.
                </div>
                <div style={{ ...p, marginBottom: 0 }}>
                  <B>Nada aqui é recomendação de investimento.</B> O app organiza dado público da B3 e testa regras
                  que você escolheu. A decisão, o dinheiro e o risco são seus.
                </div>
              </Dobra>

              {/* ======================= 13 ======================= */}
              <Dobra id="ir" titulo="13 · Relatório de IR e DARF"
                resumo="O que o relatório da aba RESULTADOS calcula, de onde vêm os números e o que conferir antes de pagar."
                aberta={aberta("ir")} onToggle={dobrar}>
                <div style={p}>
                  <B>Onde fica.</B> No fim da aba RESULTADOS, com atalho no cabeçalho da aba e em cada grupo. Escolha o
                  grupo e o mês da venda — ou o ano inteiro, ou um De/Até por dia — e baixe em Excel ou imprima/salve
                  em PDF.
                </div>
                <div style={p}>
                  <B>De onde vêm os números.</B> Cada compra marcada em ★ acompanhar vira uma operação. O preço é sempre
                  o do COTAHIST: fechamento do pregão da compra e abertura do pregão seguinte. Quantidade e valor são os
                  do grupo. Sem o COTAHIST do dia, o relatório usa o preço do item e marca provisório — ele se corrige
                  sozinho quando a base chega.
                </div>
                <div style={p}>
                  <B>Mês do imposto.</B> A operação conta no mês da venda. Comprou no último pregão do mês e vendeu na
                  abertura do mês seguinte: entra no mês seguinte.
                </div>
                <div style={p}>
                  <B>As regras aplicadas.</B> 15% sobre o ganho líquido das operações comuns; 20% em day trade e em FII.
                  Ganho em ações é isento quando as vendas de ações do mês não passam de R$ 20 mil — com o volume do
                  overnight, na prática não se aplica. Custos somam à compra e saem da venda. Prejuízo compensa ganho
                  futuro só na mesma modalidade. O IRRF de 0,005% das vendas abate do imposto. DARF código 6015, com
                  vencimento no último dia útil do mês seguinte; abaixo de R$ 10, o valor passa para o mês seguinte.
                </div>
                <div style={p}>
                  <B>O caso que pega o overnight.</B> Day trade não é só comprar e vender no mesmo dia: vender de manhã o
                  que já se tinha e comprar o mesmo papel de novo no leilão de fechamento também é. O mesmo papel em
                  duas noites seguidas gera um day trade no dia do meio (20%, prejuízo separado), e a posição antiga
                  segue com o custo antigo. O relatório faz essa separação sozinho e avisa.
                </div>
                <div style={p}>
                  <B>O que conferir antes de pagar.</B> A nota de corretagem é o documento que vale. Em “ajustes para o
                  DARF”, informe os custos e o IRRF das notas do mês, o prejuízo que você já tinha antes do app e o tipo
                  de cada papel terminado em 11 (unit de empresa tributa como ação; cota de fundo, como FII). Se houve
                  venda fora do grupo no mesmo CPF — outra corretora, posição de longo prazo no mesmo papel —, o
                  imposto é da soma de tudo.
                </div>
                <div style={{ ...p, marginBottom: 0 }}>
                  <B>Clube de investimento.</B> Operação feita pelo clube (CNPJ do clube) não gera DARF para o cotista: o
                  IR é retido pelo administrador no resgate das cotas. Nesse caso o relatório serve só de controle.
                </div>
              </Dobra>
            </div>
          );
        })()}

        {ds && tab === "mesames" && (() => {
          const labelPeriodo = perIni != null && perFim != null ? `${fmtDate(perIni)} a ${fmtDate(perFim)}` : "—";
          const benchColLabel = mmBench.type === "rf" ? `RF ${String(mmBench.annual).replace(".", ",")}%aa`
            : mmBench.type === "ticker" ? labelBenchTicker(mmBench)
            : (customBms.find((b) => b.id === mmBench.id)?.name ?? "BENCH");
          const colLabels = { over: "OVER", pos: "POS", bench: benchColLabel, ibov: benchLabel };
          const colColor = { over: T.amber, pos: T.up, bench: "#C77DFF", ibov: "#5B9BD5" };
          const metricOpts = [["over", "OVER"], ["pos", "POS"], ["bench", benchColLabel], ["ibov", benchLabel]];
          const colsPNG = [colLabels.over, colLabels.pos, colLabels.bench, colLabels.ibov];
          const tituloCarteira = carteira.length === 1 ? carteira[0].ativo : `Carteira (${carteira.length} ativos)`;

          const addQuadro = () => persistQuadros([...mmQuadros, {
            id: String(Date.now()) + String(Math.floor(Math.random() * 1000)),
            fonte: "mix", metric: "over",
          }]);
          const mudarQuadro = (id, patch) =>
            persistQuadros(mmQuadros.map((q) => (q.id === id ? { ...q, ...patch } : q)));
          const tirarQuadro = (id) => persistQuadros(mmQuadros.filter((q) => q.id !== id));

          const rodapeCarteira = (
            <div style={{ padding: "10px 18px", fontSize: 11, color: T.faint, lineHeight: 1.6 }}>
              OVER = estratégia overnight na carteira, ponderada pelos valores · POS = manter posicionado nos mesmos ativos e proporções ·
              BENCH = aplicar o total no benchmark escolhido · {benchLabel} = manter o total no índice. Anos parciais acumulam só os meses do filtro.
              <div style={{ marginTop: 4 }}>
                <b style={{ color: T.dim }}>Período por dia:</b> aqui a noite conta no dia da venda (abertura),
                que é o dia em que o POS e o índice também se mexem — assim as quatro colunas ficam no mesmo
                calendário. Mês cortado pelo período mostra só os pregões de dentro; a renda fixa desse mês
                rende proporcional a eles.
              </div>
              <div style={{ marginTop: 4 }}>
                <b style={{ color: T.dim }}>Taxa:</b> quem opera paga, quem só fica posicionado não.
                OVER desconta {numBR(feePct, 3)}% em cada noite operada; BENCH também, quando está em
                “comprar toda noite”. POS, {benchLabel} e BENCH em “manter” são posição parada — uma compra no
                início e uma venda no fim, sem custo por pregão.
              </div>
              <div style={{ marginTop: 4 }}>
                <b style={{ color: T.dim }}>Acumulação:</b> OVER entra com o mesmo valor toda noite e o lucro sai,
                então a base é fixa e mês, ano e total são <b>soma</b> dos resultados. POS, {benchLabel} e a renda
                fixa ficam investidos, então acumulam <b>juros compostos</b>. Por isso a coluna OVER fecha somando
                e as outras não — são réguas diferentes porque são operações diferentes.
              </div>
            </div>
          );

          const rodapeEstrategia = (
            <div style={{ padding: "10px 18px", fontSize: 11, color: T.faint, lineHeight: 1.6 }}>
              OVER = resultado da estratégia, peso igual entre os papéis da noite, taxa de {numBR(feePct, 3)}% já descontada ·
              BENCH e {benchLabel} usam o mesmo calendário de noites operadas, para comparar maçã com maçã.
              <div style={{ marginTop: 4 }}>
                <b style={{ color: T.dim }}>POS fica vazio de propósito:</b> “manter posicionado nos mesmos ativos”
                não existe numa estratégia cuja lista muda toda noite. Para comparar com posição parada, use a coluna
                do índice ou um benchmark de ativo em modo “manter”.
              </div>
              <div style={{ marginTop: 4 }}>
                <b style={{ color: T.dim }}>Mês sem número</b> é mês em que a estratégia não achou sinal — não é zero
                de resultado, é ausência de operação. As estratégias de regime (Pânico, Consenso) passam meses inteiros assim.
              </div>
            </div>
          );

          return (
            <>
              <CarteiraEditor carteira={carteira} onChange={saveCarteira} tickers={tickers.filter((t) => t !== benchTickerRV)}
                marked={marked} sizing={sizing} rank={rank} />

              {/* v29 — período e benchmark valem para TODOS os quadros da aba */}
              <section style={{ background: T.panel, border: `1px solid ${T.line}`, borderRadius: 10, overflow: "hidden", marginBottom: 16 }}>
                <div style={{ padding: "14px 18px", display: "flex", flexWrap: "wrap", gap: 16, alignItems: "flex-end" }}>
                  <CamposPeriodo de={perIni} ate={perFim} onDe={setPerIni} onAte={setPerFim} dates={mmDates} />
                  <Field label="Coluna BENCH compara com">
                    <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                      <Chip active={mmBench.type === "rf"} onClick={() => setMmBench({ type: "rf", annual: mmBench.type === "rf" ? mmBench.annual : 12 })}>Renda fixa</Chip>
                      {mmBench.type === "rf" && (
                        <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                          <input type="number" step="0.1" min="0" value={mmBench.annual}
                            onChange={(e) => setMmBench({ type: "rf", annual: Math.max(0, +e.target.value || 0) })}
                            style={{ ...inputStyle, width: 70 }} />
                          <span style={{ fontFamily: T.mono, fontSize: 12, color: T.faint }}>% a.a.</span>
                        </span>
                      )}
                      {customBms.map((b) => (
                        <Chip key={b.id} active={mmBench.type === "custom" && mmBench.id === b.id}
                          onClick={() => setMmBench({ type: "custom", id: b.id })}>{b.name}</Chip>
                      ))}
                      <select value={mmBench.type === "ticker" ? mmBench.t : ""}
                        onChange={(e) => e.target.value && setMmBench({
                          type: "ticker", t: e.target.value,
                          modo: mmBench.type === "ticker" ? (mmBench.modo ?? "pos")
                            : mmBench.type === "custom" ? (mmBench.modo ?? "over") : "pos",
                        })}
                        style={{ ...inputStyle, minWidth: 100 }}>
                        <option value="">ativo…</option>
                        {tickers.map((t) => <option key={t} value={t}>{t}</option>)}
                      </select>
                      {/* v21 — comprar e ficar ≠ comprar toda noite. A segunda opção
                          é uma operação por pregão, e por isso leva a taxa. */}
                      {mmBench.type === "ticker" && (
                        <>
                          <Chip active={(mmBench.modo ?? "pos") === "pos"}
                            onClick={() => setMmBench({ ...mmBench, modo: "pos" })}>manter</Chip>
                          <Chip active={mmBench.modo === "over"}
                            onClick={() => setMmBench({ ...mmBench, modo: "over" })}>comprar toda noite</Chip>
                          <span style={{ fontSize: 11, color: T.faint }}>
                            {mmBench.modo === "over"
                              ? `opera todo pregão — taxa de ${numBR(feePct, 3)}% descontada`
                              : "posição parada — sem taxa"}
                          </span>
                        </>
                      )}
                    </div>
                  </Field>
                  <span style={{ flex: 1 }} />
                  <button onClick={addQuadro} style={{ ...btnStyle, color: T.amber, borderColor: T.amber }}>
                    + adicionar quadro
                  </button>
                </div>
                <div style={{ padding: "0 18px 13px", fontSize: 11.5, color: T.faint, lineHeight: 1.6 }}>
                  Período e benchmark valem para todos os quadros: é isso que torna os quadros comparáveis entre si.
                  Cada quadro escolhe a <b style={{ color: T.dim }}>fonte</b> (a carteira ou qualquer estratégia do app)
                  e qual coluna a <b style={{ color: T.dim }}>matriz pinta</b>. As estratégias usam os números de
                  CONFIGURAÇÕES: {btTopN} papéis por estratégia, MIX com {cfg.queda} papéis em dia de queda e {cfg.normal} nos
                  outros, janela de {btLb} pregões e piso de R$ {fmtBRL(minVolMM)} MM.
                  {mmQuadros.length > 0 && " Os quadros ficam salvos neste navegador."}
                </div>
              </section>

              <QuadroMesAMes
                titulo={tituloCarteira} cor={MM_CORES.carteira} labelPeriodo={labelPeriodo}
                colLabels={colLabels} colColor={colColor} metricOpts={metricOpts}
                res={mesames} metric={mmMetric} onMetric={setMmMetric}
                onExport={mesames ? () => exportMesamesPNG(mesames, tituloCarteira, colLabels[mmMetric], labelPeriodo, colsPNG) : null}
                aviso={carteira.length === 0 ? "Monte a carteira acima para gerar o quadro."
                  : !mesames ? "Sem dados para o filtro selecionado." : null}
                rodape={rodapeCarteira} />

              {mmExtras.map((q) => {
                const ehCarteira = q.fonte === "carteira";
                const titulo = ehCarteira ? tituloCarteira : q.nome;
                return (
                  <QuadroMesAMes key={q.id}
                    titulo={titulo} cor={MM_CORES[q.fonte] ?? T.amber} labelPeriodo={labelPeriodo}
                    colLabels={colLabels} colColor={colColor} metricOpts={metricOpts}
                    res={q.res} metric={q.metric ?? "over"}
                    onMetric={(m) => mudarQuadro(q.id, { metric: m })}
                    onRemove={() => tirarQuadro(q.id)}
                    onExport={q.res ? () => exportMesamesPNG(q.res, titulo, colLabels[q.metric ?? "over"], labelPeriodo, colsPNG) : null}
                    seletor={(
                      <span style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <select value={q.fonte} onChange={(e) => mudarQuadro(q.id, { fonte: e.target.value })}
                          style={{ ...inputStyle, minWidth: 230, fontWeight: 700 }}>
                          {/* v35 — o que está escondido em CONFIGURAÇÕES some da lista,
                              menos a fonte que este quadro já usa */}
                          {Object.entries(MM_FONTES)
                            .filter(([k]) => k === q.fonte || k === "carteira"
                              || !ocultos.has(MM_JANELA[k] ?? "n_" + k))
                            .map(([k, nome]) => (
                              <option key={k} value={k}>{nome}</option>
                            ))}
                        </select>
                        {MM_GUIA[q.fonte] && (
                          <button type="button" onClick={() => abrirManual(MM_GUIA[q.fonte])}
                            title="abrir a ficha desta estratégia no READ ME"
                            style={{ ...btnStyle, padding: "3px 9px", color: T.faint }}>?</button>
                        )}
                      </span>
                    )}
                    aviso={ehCarteira && carteira.length === 0 ? "Monte a carteira acima para gerar o quadro."
                      : !indPack && !ehCarteira ? "Base curta demais para rodar as estratégias (precisa de 150 pregões)."
                      : !q.res ? "Sem noite operada no período para esta fonte." : null}
                    rodape={ehCarteira ? rodapeCarteira : rodapeEstrategia} />
                );
              })}

              <button onClick={addQuadro} style={{ ...btnStyle, color: T.amber, borderColor: T.amber, width: "100%", padding: "11px 0" }}>
                + adicionar quadro mês a mês
              </button>
            </>
          );
        })()}
      </main>
    </div>
  );
}
