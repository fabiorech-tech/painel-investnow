/* Painel InvestNow: lógica do navegador.
   Cripto e câmbio: WebSocket público da Binance (tick a tick).
   B3, EUA e renda fixa: função `api` no Supabase, atualizada a cada 30 s. */
(() => {
  "use strict";
  const API = window.PAINEL_CONFIG.api;
  const BINANCE_WS = "wss://stream.binance.com:9443";
  const BINANCE_REST = "https://api.binance.com/api/v3";
  const CLASSES = { b3: "Ações B3", eua: "Ações EUA", cripto: "Cripto", cambio: "Câmbio", commodities: "Commodities", treasury: "Treasuries EUA", rendafixa: "Juros Brasil" };
  const ATRASO = { cripto: "Ao vivo", cambio: "Ao vivo", rendafixa: "Diário", treasury: "Atraso ~15 min", b3: "Atraso 15 min", eua: "Atraso ~15 min", commodities: "Atraso ~10 min" };
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];

  const est = {
    sessao: ler("painel.sessao") || "",
    eu: null, usuarios: [],
    ativos: [],
    cot: {},            // simbolo -> {preco, variacao, anterior, volume, hora}
    sel: ler("painel.sel") || "BTC",
    iv: ler("painel.iv") || "15m",
    decisoes: [], alertas: [], disparos: [], indicadores: [], tesouro: [], noticias: [],
    ws: null, wsKline: null,
  };

  function ler(k) { try { return localStorage.getItem(k); } catch { return null; } }
  function gravar(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} }

  // ---------- API ----------
  async function api(acao, params = {}) {
    const r = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-sessao": est.sessao },
      body: JSON.stringify({ acao, ...params }),
    });
    const j = await r.json().catch(() => ({ erro: `Erro ${r.status}` }));
    if (r.status === 401 && acao !== "entrar") { sair(false); throw new Error(j.erro); }
    if (!r.ok || j.erro) throw new Error(j.erro || `Erro ${r.status}`);
    return j.dados;
  }

  // ---------- Formatação ----------
  const ehJuros = (a) => a && (a.classe === "rendafixa" || a.classe === "treasury");
  const moeda = (a) => ehJuros(a) ? "%" : (a.classe === "b3" || a.codigo.endsWith("BRL")) ? "R$" : "US$";
  const ehIndice = (a) => a.codigo.startsWith("^");
  function casas(v, a) {
    if (ehJuros(a)) return a.classe === "treasury" ? 3 : 2;
    if (v == null) return 2;
    const x = Math.abs(v);
    return x >= 1000 ? 2 : x >= 1 ? (a && a.classe === "cambio" ? 4 : 2) : x >= 0.01 ? 4 : 6;
  }
  function fmtN(v, d = 2) { return v == null || isNaN(v) ? "—" : Number(v).toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d }); }
  function fmtPreco(v, a) {
    if (v == null) return "—";
    const n = fmtN(v, casas(v, a));
    if (!a || ehIndice(a)) return n;
    return ehJuros(a) ? `${n}%` : n;
  }
  function fmtVar(v, a) {
    if (v == null || isNaN(v)) return "—";
    const sinal = v > 0 ? "+" : v < 0 ? "−" : "";
    const abs = Math.abs(v);
    return ehJuros(a) ? `${sinal}${fmtN(abs, a.classe === "treasury" ? 3 : 2)} p.p.` : `${sinal}${fmtN(abs, 2)}%`;
  }
  const tom = (v) => v > 0 ? "alta" : v < 0 ? "baixa" : "";
  const dataHora = (iso) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const numBR = (s) => Number(String(s).replace(/\./g, "").replace(",", "."));
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const porSimbolo = (s) => est.ativos.find((a) => a.simbolo === s);

  let avisoT;
  function aviso(msg, ruim = false) {
    const el = $("#aviso");
    el.textContent = msg; el.className = "aviso" + (ruim ? " ruim" : ""); el.hidden = false;
    clearTimeout(avisoT); avisoT = setTimeout(() => (el.hidden = true), 3500);
  }

  // ---------- Login ----------
  gravar("painel.codigo", null); // código compartilhado antigo, não é mais usado
  function telaLogin(qual) {
    $("#app").hidden = true; $("#tela-login").hidden = false;
    $("#form-login").hidden = qual !== "login"; $("#form-nova-senha").hidden = qual !== "senha";
    (qual === "senha" ? $("#nova-senha") : $("#login")).focus();
  }
  function aposEntrar(eu) {
    est.eu = eu;
    if (eu.trocar_senha) return telaLogin("senha");
    $("#usuario-topo").innerHTML = `<b>${esc(eu.nome)}</b>`;
    $('.abas button[data-aba="equipe"]').hidden = !eu.admin;
    $("#form-ativo").hidden = !eu.admin;
    iniciar();
  }
  function sair(chamarApi = true) {
    if (chamarApi && est.sessao) api("sair").catch(() => {});
    gravar("painel.sessao", null); est.sessao = ""; est.eu = null;
    if (est.ws) est.ws.close(); if (est.wsKline) est.wsKline.close();
    $("#senha").value = ""; telaLogin("login");
  }
  $("#form-login").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#login-erro").hidden = true;
    try {
      const r = await api("entrar", { login: $("#login").value, senha: $("#senha").value });
      est.sessao = r.token; gravar("painel.sessao", r.token); gravar("painel.login", $("#login").value.trim());
      $("#senha").value = "";
      aposEntrar(r.usuario);
    } catch (err) { $("#login-erro").textContent = err.message || "Não foi possível entrar"; $("#login-erro").hidden = false; }
  });
  $("#form-nova-senha").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#nova-senha-erro"); err.hidden = true;
    const a = $("#nova-senha").value, b = $("#nova-senha2").value;
    if (a !== b) { err.textContent = "As duas senhas não são iguais"; err.hidden = false; return; }
    try {
      const eu = await api("senha_trocar", { senha: a });
      e.target.reset(); aposEntrar(eu); aviso("Senha salva");
    } catch (x) { err.textContent = x.message; err.hidden = false; }
  });
  $("#sair").addEventListener("click", () => sair());
  $("#minha-senha").addEventListener("click", () => {
    $("#nova-senha-erro").hidden = true;
    $("#form-nova-senha h2").textContent = "Trocar senha";
    $("#form-nova-senha .mudo").textContent = "Escolha uma nova senha com pelo menos 8 caracteres.";
    telaLogin("senha");
  });
  $("#login").value = ler("painel.login") || "";

  // ---------- Lista de ativos ----------
  function desenharLista() {
    const cont = $("#quadros");
    cont.innerHTML = "";
    const ordem = ["b3", "eua", "cripto", "cambio", "commodities", "tesouro", "treasury", "rendafixa", "ind-br", "ind-eua"];
    for (const chave of ordem) {
      if (chave === "tesouro") { cont.append(quadroTesouro()); continue; }
      if (chave.startsWith("ind-")) { cont.append(quadroIndicadores(chave.slice(4))); continue; }
      const grupo = est.ativos.filter((a) => a.classe === chave);
      if (!grupo.length) continue;
      const q = novoQuadro(CLASSES[chave], ATRASO[chave], "q-" + chave);
      const cab = document.createElement("div");
      cab.className = "linha-cab rotulo";
      cab.innerHTML = `<span>Ativo</span><span class="dir">${ehJuros(grupo[0]) ? "Taxa" : "Preço"}</span><span class="dir">Dia</span>`;
      const linhas = document.createElement("div"); linhas.className = "linhas";
      for (const a of grupo) {
        const b = document.createElement("button");
        b.type = "button"; b.className = "linha-ativo"; b.dataset.sim = a.simbolo;
        b.setAttribute("aria-current", a.simbolo === est.sel ? "true" : "false");
        b.innerHTML = `<span class="la-id"><span class="la-sim">${esc(a.simbolo)}</span><span class="la-nome">${esc(a.nome)}</span></span>
          <span class="la-preco" data-p>—</span><span class="chip" data-v>—</span>`;
        b.addEventListener("click", () => selecionar(a.simbolo, true));
        linhas.append(b);
      }
      q.append(cab, linhas);
      cont.append(q);
      grupo.forEach((a) => pintarLinha(a.simbolo));
    }
    desenharFita();
    $("#cmd-lista").innerHTML = est.ativos.map((a) => `<option value="${esc(a.simbolo)}">${esc(a.nome)}</option>`).join("");
  }

  // ---------- Fita de cotações (topo) ----------
  function desenharFita() {
    const itens = est.ativos.filter((a) => a.fonte !== "bcb").map((a) =>
      `<button type="button" class="fita-item" data-sim="${esc(a.simbolo)}"><b>${esc(a.simbolo)}</b> <span class="num" data-p>—</span> <span class="num" data-v></span></button>`).join("");
    // duas cópias para a rolagem contínua
    $("#fita").innerHTML = itens + `<span class="fita-copia" aria-hidden="true">${itens}</span>`;
    est.ativos.forEach((a) => pintarFita(a.simbolo));
  }
  function pintarFita(sim) {
    const a = porSimbolo(sim); const q = est.cot[sim];
    if (!a || !q) return;
    for (const el of document.querySelectorAll(`.fita-item[data-sim="${CSS.escape(sim)}"]`)) {
      el.querySelector("[data-p]").textContent = fmtPreco(q.preco, a);
      const v = el.querySelector("[data-v]");
      v.textContent = fmtVar(q.variacao, a); v.className = "num " + tom(q.variacao);
    }
  }
  $("#fita").addEventListener("click", (e) => { const b = e.target.closest(".fita-item"); if (b) selecionar(b.dataset.sim, true); });

  // ---------- Linha de comando: ir para um ativo ----------
  $("#form-cmd").addEventListener("submit", (e) => {
    e.preventDefault();
    const t = $("#cmd").value.trim().toUpperCase(); if (!t) return;
    const a = est.ativos.find((x) => x.simbolo.toUpperCase() === t || x.codigo.toUpperCase() === t)
      || est.ativos.find((x) => x.simbolo.toUpperCase().startsWith(t))
      || est.ativos.find((x) => x.nome.toUpperCase().includes(t));
    if (!a) { aviso(`Nenhum ativo da lista com “${t}”. Adicione na aba Ativos.`, true); return; }
    $("#cmd").value = ""; $("#cmd").blur();
    selecionar(a.simbolo, true);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && !e.ctrlKey && !e.metaKey && !/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName)) { e.preventDefault(); $("#cmd").focus(); }
  });
  function novoQuadro(titulo, selo, id) {
    const q = document.createElement("section");
    q.className = "quadro"; q.id = id;
    q.setAttribute("aria-label", titulo);
    q.innerHTML = `<div class="quadro-cab"><h2>${esc(titulo)}</h2><span class="rotulo">${esc(selo || "")}</span></div>`;
    return q;
  }

  // ---------- Tesouro Direto ----------
  const NOMES_TD = { "Tesouro Selic": "Selic", "Tesouro Prefixado": "Prefixado", "Tesouro Prefixado com Juros Semestrais": "Prefixado com juros", "Tesouro IPCA+": "IPCA+", "Tesouro IPCA+ com Juros Semestrais": "IPCA+ com juros" };
  function quadroTesouro() {
    const ts = est.tesouro;
    const vivo = ts.length && ts[0].aoVivo;
    const selo = !ts.length ? "Tesouro Direto" : vivo ? `Hoje ${ts[0].hora}` : `Fechamento ${ts[0].data.slice(0, 5)}`;
    const q = novoQuadro("Tesouro Direto", selo, "q-tesouro");
    if (!ts.length) { q.insertAdjacentHTML("beforeend", `<p class="mudo">Carregando taxas…</p>`); return q; }
    let html = `<div class="linha-cab rotulo"><span>Título</span><span class="dir">Taxa</span><span class="dir">Dia</span></div>`;
    let grupo = "";
    for (const t of ts) {
      if (t.tipo !== grupo) { grupo = t.tipo; html += `<div class="subgrupo rotulo">${esc(NOMES_TD[t.tipo] || t.tipo)}</div>`; }
      const d = t.taxa != null && t.taxaAnterior != null ? t.taxa - t.taxaAnterior : null;
      const sel = t.tipo === "Tesouro Selic" ? "Selic + " : t.tipo.startsWith("Tesouro IPCA") ? "IPCA + " : "";
      html += `<div class="linha-info"><span class="nm"><b class="num">${esc(t.vencimento.slice(6))}</b><span>vence ${esc(t.vencimento)} · R$ ${fmtN(t.pu)}</span></span>
        <span class="num dir">${sel}${fmtN(t.taxa, t.tipo === "Tesouro Selic" ? 4 : 2)}%</span><span class="chip ${tom(-(d || 0))}">${d == null ? "—" : fmtBp(d)}</span></div>`;
    }
    q.insertAdjacentHTML("beforeend", `<div class="linhas">${html}</div><p class="nota">${vivo ? `Taxa de compra no site do Tesouro Direto, atualizada às ${esc(ts[0].hora)}. O Tesouro revisa as taxas algumas vezes por pregão. Dia = diferença contra o último fechamento.` : "Taxa de compra do Tesouro Direto no último fechamento."} Taxa em queda deixa o título mais caro.</p>`);
    return q;
  }
  const fmtBp = (d) => (d > 0 ? "+" : d < 0 ? "−" : "") + fmtN(Math.abs(d), 2) + " p.p.";

  // ---------- Indicadores econômicos ----------
  function quadroIndicadores(grupo) {
    const lista = est.indicadores.filter((i) => i.grupo === grupo);
    const q = novoQuadro(grupo === "br" ? "Indicadores Brasil" : "Indicadores EUA", grupo === "br" ? "BCB · IBGE" : "FRED", "q-ind-" + grupo);
    if (!lista.length) { q.insertAdjacentHTML("beforeend", `<p class="mudo">Carregando indicadores…</p>`); return q; }
    let html = `<div class="linha-cab rotulo"><span>Indicador</span><span class="dir">Último</span><span class="dir">Antes</span></div>`;
    for (const i of lista) {
      const casasI = i.unidade === "R$" ? 4 : i.unidade === "mil" || i.unidade === "pts" ? (i.unidade === "pts" ? 1 : 0) : 2;
      const fmt = (v) => v == null ? "—" : i.unidade === "R$" ? "R$ " + fmtN(v, casasI) : i.unidade === "mil" ? (v > 0 ? "+" : v < 0 ? "−" : "") + fmtN(Math.abs(v), 0) + " mil" : i.unidade === "pts" ? fmtN(v, 1) : fmtN(v, 2) + "%";
      html += `<div class="linha-info"><span class="nm"><b>${esc(i.nome)}</b><span>${esc(i.data || "sem dado")} · ${esc(i.fonte)}</span></span>
        <span class="num dir">${fmt(i.valor)}</span><span class="num dir mudo">${fmt(i.anterior)}</span></div>`;
    }
    q.insertAdjacentHTML("beforeend", `<div class="linhas">${html}</div>`);
    return q;
  }
  function trocarQuadro(id, novo) { const v = document.getElementById(id); if (v) v.replaceWith(novo); }
  async function buscarIndicadores() {
    try { est.indicadores = await api("indicadores"); trocarQuadro("q-ind-br", quadroIndicadores("br")); trocarQuadro("q-ind-eua", quadroIndicadores("eua")); } catch {}
  }
  async function buscarTesouro() {
    try { est.tesouro = await api("tesouro"); trocarQuadro("q-tesouro", quadroTesouro()); } catch {}
  }

  // ---------- Notícias ----------
  function tempoAtras(ms) {
    const m = Math.round((Date.now() - ms) / 60000);
    if (m < 1) return "agora"; if (m < 60) return `há ${m} min`;
    const h = Math.round(m / 60); if (h < 24) return `há ${h} h`;
    return new Date(ms).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  }
  async function buscarNoticias() {
    try {
      est.noticias = await api("noticias");
      $("#l-noticias").innerHTML = est.noticias.map((n) => `<li><a href="${esc(n.link)}" target="_blank" rel="noopener">${esc(n.titulo)}</a>
        <span class="meta"><span>${esc(n.fonte)}</span><span>${n.quando ? tempoAtras(n.quando) : ""}</span></span></li>`).join("") || `<li class="mudo">Sem notícias agora.</li>`;
      $("#n-hora").textContent = "Atualizado " + new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    } catch { $("#n-hora").textContent = "Falha ao atualizar"; }
  }

  function pintarLinha(sim, anterior) {
    const a = porSimbolo(sim); const q = est.cot[sim];
    pintarFita(sim);
    const b = document.querySelector(`.linha-ativo[data-sim="${CSS.escape(sim)}"]`);
    if (!a || !b || !q) return;
    const p = b.querySelector("[data-p]"); const v = b.querySelector("[data-v]");
    p.textContent = fmtPreco(q.preco, a);
    v.textContent = fmtVar(q.variacao, a);
    v.className = "chip " + tom(q.variacao);
    if (anterior != null && q.preco !== anterior) {
      const c = q.preco > anterior ? "pisca-alta" : "pisca-baixa";
      p.classList.remove("pisca-alta", "pisca-baixa"); void p.offsetWidth; p.classList.add(c);
      setTimeout(() => p.classList.remove(c), 250);
    }
  }
  function atualizarCot(sim, dados) {
    const ant = est.cot[sim]?.preco;
    est.cot[sim] = { ...est.cot[sim], ...dados };
    pintarLinha(sim, ant);
    if (sim === est.sel) pintarCabecalho();
  }

  // ---------- Binance ao vivo ----------
  function conectarBinance() {
    const bin = est.ativos.filter((a) => a.fonte === "binance");
    if (est.ws) { est.ws.onclose = null; est.ws.close(); }
    if (!bin.length) return;
    const streams = bin.map((a) => a.codigo.toLowerCase() + "@ticker").join("/");
    const ws = new WebSocket(`${BINANCE_WS}/stream?streams=${streams}`);
    est.ws = ws;
    ws.onopen = () => $("#st-binance").className = "fonte-st ok";
    ws.onmessage = (ev) => {
      const d = JSON.parse(ev.data).data; if (!d) return;
      const a = bin.find((x) => x.codigo === d.s); if (!a) return;
      atualizarCot(a.simbolo, { preco: +d.c, variacao: +d.P, anterior: +d.x || +d.o, volume: +d.q, hora: d.E });
    };
    ws.onclose = () => { $("#st-binance").className = "fonte-st falha"; setTimeout(conectarBinance, 3000); };
  }

  // ---------- Cotações com atraso ----------
  async function buscarAtrasadas() {
    try {
      const lista = await api("cotacoes");
      for (const q of lista) if (q.preco != null) atualizarCot(q.simbolo, q);
      $("#st-atraso").className = "fonte-st ok";
      $("#st-atraso").title = "Atualizado às " + new Date().toLocaleTimeString("pt-BR");
      if (est.decisoes.length) desenharDecisoes();
    } catch { $("#st-atraso").className = "fonte-st falha"; }
  }

  // ---------- Gráfico ----------
  let chart, velasS, volS, dadosVelas = [];
  const fuso = () => -new Date().getTimezoneOffset() * 60; // segundos para hora local
  const cor = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  function criarGrafico() {
    const el = $("#grafico");
    chart = LightweightCharts.createChart(el, {
      autoSize: true,
      layout: { background: { color: "transparent" }, textColor: cor("--ink-muted"), fontFamily: "'IBM Plex Mono', ui-monospace, monospace", fontSize: 11 },
      grid: { vertLines: { color: "#07241c" }, horzLines: { color: "#07241c" } },
      rightPriceScale: { borderColor: cor("--hairline") },
      timeScale: { borderColor: cor("--hairline"), timeVisible: true, secondsVisible: false },
      crosshair: { mode: 0 },
      localization: { locale: "pt-BR", priceFormatter: (p) => fmtN(p, casas(p, porSimbolo(est.sel))) },
    });
    velasS = chart.addCandlestickSeries({
      upColor: cor("--gain"), downColor: cor("--loss"), borderVisible: false,
      wickUpColor: cor("--gain"), wickDownColor: cor("--loss"),
    });
    volS = chart.addHistogramSeries({ priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    chart.subscribeCrosshairMove((p) => {
      const d = p && p.seriesData && p.seriesData.get(velasS);
      mostrarOHLC(d || dadosVelas[dadosVelas.length - 1]);
    });
  }
  function mostrarOHLC(d) {
    const a = porSimbolo(est.sel);
    if (!d || !a) { $("#g-ohlc").textContent = ""; return; }
    if (a.fonte === "bcb") { $("#g-ohlc").textContent = `Valor ${fmtPreco(d.close, a)}`; return; }
    $("#g-ohlc").innerHTML = `<span>A ${fmtN(d.open, casas(d.open, a))}</span><span>M ${fmtN(d.high, casas(d.high, a))}</span><span>m ${fmtN(d.low, casas(d.low, a))}</span><span>F ${fmtN(d.close, casas(d.close, a))}</span>`;
  }
  const paraVela = (v) => ({ time: Math.floor(v.t / 1000) + fuso(), open: v.o, high: v.h, low: v.l, close: v.c });
  const paraVol = (v) => ({ time: Math.floor(v.t / 1000) + fuso(), value: v.v, color: (v.c >= v.o ? cor("--gain") : cor("--loss")) + "55" });

  let pedidoVelas = 0, timerVelas;
  async function carregarVelas() {
    const a = porSimbolo(est.sel); if (!a) return;
    const meu = ++pedidoVelas;
    clearTimeout(timerVelas);
    if (est.wsKline) { est.wsKline.onclose = null; est.wsKline.close(); est.wsKline = null; }
    const rf = a.fonte === "bcb";
    $$("#intervalos button").forEach((b) => { b.disabled = rf && b.dataset.iv !== "1d"; b.setAttribute("aria-pressed", String((rf ? "1d" : est.iv) === b.dataset.iv)); });
    const iv = rf ? "1d" : est.iv;
    $("#graf-msg").textContent = "Carregando velas…"; $("#graf-msg").hidden = false;
    try {
      let lista;
      if (a.fonte === "binance") {
        const r = await fetch(`${BINANCE_REST}/klines?symbol=${a.codigo}&interval=${iv}&limit=500`);
        lista = (await r.json()).map((x) => ({ t: x[0], o: +x[1], h: +x[2], l: +x[3], c: +x[4], v: +x[5] }));
      } else {
        lista = await api("velas", { simbolo: a.simbolo, intervalo: iv });
      }
      if (meu !== pedidoVelas) return;
      // remove horários repetidos (o gráfico exige ordem estrita)
      const vistos = new Set(); lista = lista.filter((v) => !vistos.has(v.t) && vistos.add(v.t));
      dadosVelas = lista.map(paraVela);
      velasS.setData(dadosVelas);
      volS.setData(rf ? [] : lista.map(paraVol));
      chart.timeScale().fitContent();
      const mostrar = matchMedia("(max-width: 600px)").matches ? 60 : 120;
      if (lista.length > mostrar) chart.timeScale().setVisibleLogicalRange({ from: lista.length - mostrar, to: lista.length + 3 });
      mostrarOHLC(dadosVelas[dadosVelas.length - 1]);
      $("#graf-msg").hidden = !!lista.length;
      if (!lista.length) $("#graf-msg").textContent = "Sem negociação nesse intervalo.";
      if (a.fonte === "binance") velasAoVivo(a, iv);
      else timerVelas = setTimeout(carregarVelas, rf ? 3_600_000 : 60_000);
    } catch (e) {
      if (meu !== pedidoVelas) return;
      $("#graf-msg").textContent = "Não consegui carregar as velas. Tentando de novo em 30 s.";
      timerVelas = setTimeout(carregarVelas, 30_000);
    }
  }
  function velasAoVivo(a, iv) {
    const ws = new WebSocket(`${BINANCE_WS}/ws/${a.codigo.toLowerCase()}@kline_${iv}`);
    est.wsKline = ws;
    ws.onmessage = (ev) => {
      const k = JSON.parse(ev.data).k; if (!k) return;
      const v = { t: k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v };
      const vela = paraVela(v);
      velasS.update(vela); volS.update(paraVol(v));
      if (dadosVelas.length && dadosVelas[dadosVelas.length - 1].time === vela.time) dadosVelas[dadosVelas.length - 1] = vela; else dadosVelas.push(vela);
    };
    ws.onclose = () => { if (est.wsKline === ws) setTimeout(() => { if (est.wsKline === ws) velasAoVivo(a, iv); }, 3000); };
  }

  function pintarCabecalho() {
    const a = porSimbolo(est.sel); if (!a) return;
    const q = est.cot[a.simbolo] || {};
    $("#g-simbolo").textContent = a.simbolo;
    $("#g-nome").textContent = a.nome;
    const vivo = a.fonte === "binance";
    $("#g-fonte").textContent = vivo ? "Ao vivo" : a.fonte === "bcb" ? "Banco Central · diário" : ATRASO[a.classe] || "Com atraso";
    $("#g-fonte").className = "selo" + (vivo ? " vivo" : "");
    const m = moeda(a);
    $("#g-preco").textContent = (m !== "%" && !ehIndice(a) && a.classe !== "commodities" ? m + " " : "") + fmtPreco(q.preco, a);
    $("#g-var").textContent = fmtVar(q.variacao, a);
    $("#g-var").className = "num chip " + tom(q.variacao);
    document.title = q.preco != null ? `${a.simbolo} ${fmtPreco(q.preco, a)} · Painel InvestNow` : "Painel InvestNow";
  }

  function selecionar(sim, rolar) {
    if (!porSimbolo(sim)) sim = est.ativos[0]?.simbolo;
    if (!sim) return;
    est.sel = sim; gravar("painel.sel", sim);
    $$(".linha-ativo").forEach((b) => b.setAttribute("aria-current", String(b.dataset.sim === sim)));
    pintarCabecalho();
    carregarVelas();
    if (rolar && matchMedia("(max-width: 980px)").matches) $(".destaque").scrollIntoView({ behavior: "smooth", block: "start" });
  }
  $("#intervalos").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-iv]"); if (!b || b.disabled) return;
    est.iv = b.dataset.iv; gravar("painel.iv", est.iv); carregarVelas();
  });

  // ---------- Abas ----------
  function abrirAba(nome) {
    $$(".abas button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.aba === nome)));
    $$(".aba").forEach((s) => (s.hidden = s.id !== "aba-" + nome));
  }
  $(".abas").addEventListener("click", (e) => { const b = e.target.closest("button[data-aba]"); if (b) abrirAba(b.dataset.aba); });
  function contador(aba, n) {
    const b = document.querySelector(`.abas button[data-aba="${aba}"]`);
    b.innerHTML = b.textContent.replace(/\d+$/, "").trim() + (n ? ` <span class="cont">${n}</span>` : "");
  }

  function opcoesAtivos(sel, comTesouro = false) {
    sel.innerHTML = est.ativos.map((a) => `<option value="${esc(a.simbolo)}">${esc(a.simbolo)} · ${esc(a.nome)}</option>`).join("")
      + (comTesouro && est.tesouro.length ? `<optgroup label="Tesouro Direto">${est.tesouro.map((t) =>
        `<option value="${esc(chaveTD(t))}">${esc(nomeTD(t))}</option>`).join("")}</optgroup>` : "");
    sel.value = est.sel;
  }
  const chaveTD = (t) => `TD|${t.tipo}|${t.vencimento}`;
  const nomeTD = (t) => `Tesouro ${NOMES_TD[t.tipo] || t.tipo} ${t.vencimento.slice(6)}`;
  const tituloPorChave = (k) => est.tesouro.find((t) => chaveTD(t) === k);
  function nomeAlvoAlerta(sim) {
    if (!sim.startsWith("TD|")) return sim;
    const [, tipo, venc] = sim.split("|");
    return nomeTD({ tipo, vencimento: venc });
  }

  // ---------- Decisões ----------
  $$("[data-abrir]").forEach((b) => b.addEventListener("click", () => {
    const tipo = b.dataset.abrir;
    if (tipo === "alerta") {
      abrirAba("alertas"); opcoesAtivos($("#a-simbolo"), true); $("#form-alerta").hidden = false; ajustarRotuloAlerta(); $("#a-valor").focus();
    } else {
      abrirAba("decisoes"); opcoesAtivos($("#d-simbolo"));
      $("#d-lado").value = tipo;
      const q = est.cot[est.sel]; const a = porSimbolo(est.sel);
      $("#d-preco").value = q?.preco != null ? String(Number(q.preco.toFixed(casas(q.preco, a)))).replace(".", ",") : "";
      $("#form-decisao").hidden = false; $("#d-qtd").focus();
    }
    $(".abas").scrollIntoView({ behavior: "smooth", block: "start" });
  }));
  $$("[data-fechar]").forEach((b) => b.addEventListener("click", () => (b.closest("form").hidden = true)));
  $("#d-simbolo").addEventListener("change", () => {
    const s = $("#d-simbolo").value; const q = est.cot[s];
    if (q?.preco != null) $("#d-preco").value = String(Number(q.preco.toFixed(casas(q.preco, porSimbolo(s))))).replace(".", ",");
  });

  $("#form-decisao").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.submitter; btn.disabled = true;
    try {
      const d = await api("decisao_adicionar", {
        simbolo: $("#d-simbolo").value, lado: $("#d-lado").value,
        preco: numBR($("#d-preco").value), quantidade: numBR($("#d-qtd").value),
        motivo: $("#d-motivo").value,
      });
      est.decisoes.unshift(d); desenharDecisoes();
      e.target.reset(); e.target.hidden = true; aviso("Decisão registrada");
    } catch (err) { aviso(err.message, true); }
    btn.disabled = false;
  });

  function resultado(d) {
    const q = est.cot[d.simbolo];
    if (!q || q.preco == null) return null;
    const r = (q.preco - d.preco) / d.preco * 100;
    return d.lado === "compra" ? r : -r;
  }
  function desenharDecisoes() {
    const tb = $("#t-decisoes tbody");
    $("#v-decisoes").hidden = est.decisoes.length > 0;
    $("#t-decisoes").closest(".tabela-rolagem").hidden = !est.decisoes.length;
    contador("decisoes", est.decisoes.length);
    let certas = 0, medidas = 0, soma = 0;
    tb.innerHTML = est.decisoes.map((d) => {
      const a = porSimbolo(d.simbolo);
      const r = resultado(d);
      if (r != null) { medidas++; soma += r; if (r > 0) certas++; }
      return `<tr>
        <td class="num">${dataHora(d.criado_em)}</td>
        <td><b>${esc(d.simbolo)}</b></td>
        <td><span class="lado ${d.lado}">${d.lado}</span></td>
        <td class="dir num">${fmtPreco(Number(d.preco), a)}</td>
        <td class="dir num">${fmtN(Number(d.quantidade), Number(d.quantidade) % 1 ? 4 : 0)}</td>
        <td class="dir num">${fmtPreco(est.cot[d.simbolo]?.preco, a)}</td>
        <td class="dir"><span class="chip ${tom(r)}">${r == null ? "—" : (r > 0 ? "+" : r < 0 ? "−" : "") + fmtN(Math.abs(r)) + "%"}</span></td>
        <td class="motivo">${esc(d.motivo)}${d.autor ? ` <span class="mudo">· ${esc(d.autor)}</span>` : ""}</td>
        <td><button class="btn-x" type="button" data-del-dec="${d.id}" title="Apagar decisão" aria-label="Apagar decisão">✕</button></td>
      </tr>`;
    }).join("");
    $("#resumo-decisoes").innerHTML = medidas ? `
      <div class="resumo-item"><span>Decisões</span><b>${est.decisoes.length}</b></div>
      <div class="resumo-item"><span>Acertando agora</span><b>${certas} de ${medidas}</b></div>
      <div class="resumo-item destaque-num"><span>Resultado médio</span><b class="${tom(soma)}">${(soma > 0 ? "+" : soma < 0 ? "−" : "") + fmtN(Math.abs(soma / medidas))}%</b></div>` : "";
  }
  $("#t-decisoes").addEventListener("click", (e) => confirmarApagar(e, "data-del-dec", async (id) => {
    await api("decisao_remover", { id }); est.decisoes = est.decisoes.filter((d) => d.id !== id); desenharDecisoes();
  }));

  // Apagar com dois cliques (o painel não usa janelas de confirmação)
  function confirmarApagar(e, attr, fn) {
    const b = e.target.closest(`[${attr}]`); if (!b) return;
    if (b.dataset.confirma !== "1") {
      b.dataset.confirma = "1"; b.textContent = "Apagar?"; b.classList.add("baixa");
      setTimeout(() => { if (b.isConnected) { b.dataset.confirma = ""; b.textContent = "✕"; b.classList.remove("baixa"); } }, 3000);
      return;
    }
    fn(Number(b.getAttribute(attr)) || b.getAttribute(attr)).catch((err) => aviso(err.message, true));
  }

  // ---------- Alertas ----------
  const ROTULOS = { variacao: "Variação (%)", preco_acima: "Preço alvo", preco_abaixo: "Preço alvo", volume: "Vezes a média", taxa_acima: "Taxa alvo (%)", taxa_abaixo: "Taxa alvo (%)" };
  const TIPOS_ATIVO = `<option value="variacao">Variação no dia maior que (%)</option><option value="preco_acima">Preço sobe até</option><option value="preco_abaixo">Preço cai até</option><option value="volume">Volume acima de N vezes a média</option>`;
  const TIPOS_TD = `<option value="taxa_acima">Taxa sobe até (%)</option><option value="taxa_abaixo">Taxa cai até (%)</option>`;
  let alertaTD = null;
  function ajustarRotuloAlerta() {
    const sim = $("#a-simbolo").value, td = sim.startsWith("TD|");
    if (td !== alertaTD) { $("#a-tipo").innerHTML = td ? TIPOS_TD : TIPOS_ATIVO; alertaTD = td; }
    const t = $("#a-tipo").value; $("#a-valor-rot").textContent = ROTULOS[t];
    const tit = td ? tituloPorChave(sim) : null;
    $("#a-valor").placeholder = td ? `Agora ${fmtN(tit?.taxa, tit?.tipo === "Tesouro Selic" ? 4 : 2)}` : t === "variacao" ? "Ex.: 3" : t === "volume" ? "Ex.: 2" : "Ex.: " + fmtN(est.cot[sim]?.preco ?? 0);
  }
  $("#a-tipo").addEventListener("change", ajustarRotuloAlerta);
  $("#a-simbolo").addEventListener("change", ajustarRotuloAlerta);
  function descreverAlerta(al) {
    const a = porSimbolo(al.simbolo); const v = Number(al.valor);
    const idx = al.simbolo.includes("|Tesouro Selic|") ? "Selic + " : al.simbolo.includes("|Tesouro IPCA") ? "IPCA + " : "";
    return {
      taxa_acima: `Taxa chega a ${idx}${fmtN(v, idx === "Selic + " ? 4 : 2)}% ou mais`,
      taxa_abaixo: `Taxa cai a ${idx}${fmtN(v, idx === "Selic + " ? 4 : 2)}% ou menos`,
      variacao: `Variação no dia de ${fmtN(v)}% ou mais`,
      preco_acima: `Preço chega a ${fmtPreco(v, a)} ou mais`,
      preco_abaixo: `Preço cai a ${fmtPreco(v, a)} ou menos`,
      volume: `Volume ${fmtN(v, 1)}x a média de 20 dias`,
    }[al.tipo];
  }
  $("#form-alerta").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.submitter; btn.disabled = true;
    try {
      if (!$("#a-email").checked && !$("#a-zap").checked) throw new Error("Escolha pelo menos um canal");
      const al = await api("alerta_adicionar", {
        simbolo: $("#a-simbolo").value, tipo: $("#a-tipo").value, valor: numBR($("#a-valor").value),
        email: $("#a-email").checked, whatsapp: $("#a-zap").checked,
      });
      est.alertas.unshift(al); desenharAlertas();
      $("#a-valor").value = ""; e.target.hidden = true; aviso("Alerta criado");
    } catch (err) { aviso(err.message, true); }
    btn.disabled = false;
  });
  function desenharAlertas() {
    $("#v-alertas").hidden = est.alertas.length > 0;
    $("#t-alertas").closest(".tabela-rolagem").hidden = !est.alertas.length;
    contador("alertas", est.alertas.filter((a) => a.ativo).length);
    $("#t-alertas tbody").innerHTML = est.alertas.map((al) => `<tr>
      <td><b>${esc(nomeAlvoAlerta(al.simbolo))}</b></td>
      <td>${esc(descreverAlerta(al))}</td>
      <td>${[al.whatsapp && "WhatsApp", al.email && "E-mail"].filter(Boolean).join(" · ")}</td>
      <td class="num">${al.ultimo_disparo ? dataHora(al.ultimo_disparo) : "—"}</td>
      <td><button type="button" class="situacao ${al.ativo ? "ligado" : "desligado"}" data-alt="${al.id}">${al.ativo ? "Ligado" : "Desligado"}</button></td>
      <td><button class="btn-x" type="button" data-del-al="${al.id}" title="Apagar alerta" aria-label="Apagar alerta">✕</button></td>
    </tr>`).join("");
  }
  $("#t-alertas").addEventListener("click", async (e) => {
    const t = e.target.closest("[data-alt]");
    if (t) {
      const al = est.alertas.find((x) => x.id === Number(t.dataset.alt));
      try { await api("alerta_alternar", { id: al.id, ativo: !al.ativo }); al.ativo = !al.ativo; al.ultimo_disparo = null; desenharAlertas(); }
      catch (err) { aviso(err.message, true); }
      return;
    }
    confirmarApagar(e, "data-del-al", async (id) => {
      await api("alerta_remover", { id }); est.alertas = est.alertas.filter((a) => a.id !== id); desenharAlertas();
    });
  });

  function desenharDisparos() {
    $("#v-disparos").hidden = est.disparos.length > 0;
    $("#l-disparos").innerHTML = est.disparos.map((d) => `<li>
      <span>${esc(d.mensagem)}</span>
      <span class="meta"><span class="num">${dataHora(d.criado_em)}</span>
        ${d.canais ? `<span>Enviado por ${esc(d.canais)}</span>` : ""}
        ${d.erro ? `<span class="falhou">Falhou: ${esc(d.erro)}</span>` : ""}</span>
    </li>`).join("");
  }

  // ---------- Gerenciar ativos ----------
  $("#n-classe").addEventListener("change", () => {
    const rf = $("#n-classe").value === "rendafixa";
    $("#n-codigo-campo").hidden = !rf;
    $("#n-simbolo").placeholder = { b3: "Ex.: MGLU3", eua: "Ex.: TSLA", cripto: "Ex.: ADA", cambio: "Ex.: USDTBRL", commodities: "Ex.: NG", treasury: "Ex.: TNX", rendafixa: "Ex.: TR" }[$("#n-classe").value];
  });
  $("#form-ativo").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.submitter; btn.disabled = true; btn.textContent = "Conferindo…";
    try {
      const a = await api("ativo_adicionar", {
        classe: $("#n-classe").value, simbolo: $("#n-simbolo").value, nome: $("#n-nome").value, codigo: $("#n-codigo").value,
      });
      e.target.reset(); $("#n-codigo-campo").hidden = true;
      await carregarAtivos(); aviso(`${a.simbolo} adicionado`);
    } catch (err) { aviso(err.message, true); }
    btn.disabled = false; btn.textContent = "Adicionar";
  });
  function desenharGerenciar() {
    $("#l-ativos").innerHTML = est.ativos.map((a) => `<li>
      <span class="nm"><b>${esc(a.simbolo)}</b> <span class="mudo">${esc(a.nome)} · ${CLASSES[a.classe]}</span></span>
      <button class="btn-x" type="button" data-del-at="${esc(a.simbolo)}" title="Tirar da lista" aria-label="Tirar ${esc(a.simbolo)} da lista">✕</button>
    </li>`).join("");
  }
  $("#l-ativos").addEventListener("click", (e) => confirmarApagar(e, "data-del-at", async (sim) => {
    await api("ativo_remover", { simbolo: sim }); await carregarAtivos(); aviso(`${sim} removido`);
  }));

  async function carregarAtivos() {
    est.ativos = await api("ativos");
    desenharLista(); desenharGerenciar(); conectarBinance();
    if (!porSimbolo(est.sel)) selecionar(est.ativos[0]?.simbolo);
  }

  async function carregarRegistros() {
    try {
      const [d, a, x] = await Promise.all([api("decisoes"), api("alertas"), api("disparos")]);
      est.decisoes = d; est.alertas = a;
      const novos = est.disparos.length && x.length && x[0].id !== est.disparos[0].id;
      est.disparos = x;
      desenharDecisoes(); desenharAlertas(); desenharDisparos();
      contador("disparos", 0);
      if (novos) { aviso("Novo alerta disparado: " + x[0].mensagem); contador("disparos", 1); }
    } catch (err) { aviso(err.message, true); }
  }

  // ---------- Equipe (só administradores) ----------
  function quando(iso) { return iso ? new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "nunca entrou"; }
  async function carregarEquipe() {
    if (!est.eu?.admin) return;
    try { est.usuarios = await api("usuarios"); desenharEquipe(); } catch (err) { aviso(err.message, true); }
  }
  function desenharEquipe() {
    $("#l-equipe").innerHTML = est.usuarios.map((u) => `<li>
      <span class="nm"><b>${esc(u.nome)}</b>${u.admin ? '<span class="etiqueta">Admin</span>' : ""}${u.ativo ? "" : '<span class="etiqueta off">Desativado</span>'}
        <span>Usuário: ${esc(u.login)} · Último acesso: ${quando(u.ultimo_acesso)}${u.trocar_senha && u.ativo ? " · ainda com senha provisória" : ""}</span></span>
      ${u.id === est.eu.id ? '<span class="nota">Você</span>' : `<span class="equipe-acoes">
        <button type="button" class="btn btn-fantasma btn-p" data-u-reset="${u.id}">Nova senha provisória</button>
        <button type="button" class="btn btn-fantasma btn-p" data-u-admin="${u.id}" data-v="${!u.admin}">${u.admin ? "Tirar admin" : "Tornar admin"}</button>
        <button type="button" class="btn btn-fantasma btn-p" data-u-ativo="${u.id}" data-v="${!u.ativo}">${u.ativo ? "Desativar" : "Reativar"}</button>
      </span>`}
    </li>`).join("");
  }
  function mostrarSenha(login, senha) {
    const el = $("#u-senha-msg");
    const link = location.origin + location.pathname;
    const msg = `Seu acesso ao Painel InvestNow:\n${link}\nUsuário: ${login}\nSenha provisória: ${senha}\nNo primeiro acesso o painel pede para você criar sua própria senha.`;
    el.innerHTML = `<div><span class="rotulo">Acesso criado para ${esc(login)}</span>
      <div class="senha-linha">Usuário <b>${esc(login)}</b> · Senha provisória <span class="senha-temp">${esc(senha)}</span></div>
      <span class="nota">Envie para a pessoa junto com o link. Ela troca a senha no primeiro acesso. Esta senha não aparece de novo.</span></div>
      <button type="button" class="btn btn-primario btn-p" id="u-copiar">Copiar mensagem para enviar</button>`;
    el.hidden = false;
    $("#u-copiar").onclick = async () => {
      try { await navigator.clipboard.writeText(msg); aviso("Mensagem copiada. Cole no WhatsApp ou e-mail."); }
      catch { prompt("Copie a mensagem:", msg.replace(/\n/g, " | ")); }
    };
    el.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  $("#form-usuario").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.submitter; btn.disabled = true;
    try {
      const r = await api("usuario_criar", { nome: $("#u-nome").value, login: $("#u-login").value, admin: $("#u-admin").checked });
      e.target.reset(); mostrarSenha(r.login, r.senha); carregarEquipe();
    } catch (err) { aviso(err.message, true); }
    btn.disabled = false;
  });
  $("#l-equipe").addEventListener("click", async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    try {
      if (b.dataset.uReset) { const r = await api("usuario_resetar", { id: Number(b.dataset.uReset) }); mostrarSenha(r.login, r.senha); }
      else if (b.dataset.uAdmin) await api("usuario_alterar", { id: Number(b.dataset.uAdmin), admin: b.dataset.v === "true" });
      else if (b.dataset.uAtivo) await api("usuario_alterar", { id: Number(b.dataset.uAtivo), ativo: b.dataset.v === "true" });
      carregarEquipe();
    } catch (err) { aviso(err.message, true); }
  });

  // ---------- Início ----------
  let iniciado = false;
  async function iniciar() {
    $("#tela-login").hidden = true; $("#app").hidden = false;
    if (!chart) criarGrafico();
    await carregarAtivos();
    selecionar(est.sel);
    buscarAtrasadas();
    carregarRegistros();
    buscarNoticias(); buscarIndicadores(); buscarTesouro(); carregarEquipe();
    if (iniciado) return;
    iniciado = true;
    setInterval(() => { if (!document.hidden && est.sessao) buscarAtrasadas(); }, 30_000);
    setInterval(() => { if (!document.hidden && est.sessao) carregarRegistros(); }, 60_000);
    setInterval(() => { if (!document.hidden && est.decisoes.length) desenharDecisoes(); }, 5_000);
    setInterval(() => { if (!document.hidden && est.sessao) buscarNoticias(); }, 5 * 60_000);
    setInterval(() => { if (est.sessao) buscarIndicadores(); }, 60 * 60_000);
    setInterval(() => { if (!document.hidden && est.sessao) buscarTesouro(); }, 5 * 60_000);
  }

  setInterval(() => {
    $("#relogio").textContent = new Date().toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo" }) + " Brasília";
  }, 1000);

  if (est.sessao) {
    api("eu").then(aposEntrar).catch(() => telaLogin("login"));
  } else {
    telaLogin("login");
  }
})();
