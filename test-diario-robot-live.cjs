const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const html = fs.readFileSync(__dirname + "/diario-pro-plus.html", "utf8");
const sql = fs.readFileSync(__dirname + "/supabase-robot-live.sql", "utf8");
const source = fs.readFileSync(__dirname + "/diario-robot-live.js", "utf8");

function boot(options = {}) {
    const nodes = new Map();
    const updates = [];
    const upserts = [];
    let currentRow = options.initialRow ?? null;
    let queryError = options.queryError ?? null;
    let confirmResult = options.confirmResult ?? true;

    const node = (id) => {
        if (!nodes.has(id)) {
            nodes.set(id, {
                id,
                value: "",
                innerHTML: "",
                textContent: "",
                className: "",
                hidden: false,
                disabled: false,
                classList: {
                    _set: new Set(),
                    toggle(cls, force) {
                        if (force) this._set.add(cls);
                        else this._set.delete(cls);
                    },
                    contains(cls) {
                        return this._set.has(cls);
                    }
                },
                addEventListener(type, fn) {
                    this["on" + type] = fn;
                }
            });
        }
        return nodes.get(id);
    };

    const ctx = {
        console,
        Date,
        Math,
        Number,
        String,
        Boolean,
        Object,
        Array,
        JSON,
        document: {
            hidden: false,
            getElementById: node,
            addEventListener() {}
        },
        window: {
            confirm: () => confirmResult,
            addEventListener() {}
        },
        alert: (m) => ctx.alerts.push(m),
        toast: (m) => ctx.toasts.push(m),
        escapeHtml: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
        fmtCurrency: (v) => `${v < 0 ? "-" : ""}R$ ${Math.abs(v).toFixed(2).replace(".", ",")}`,
        setTimeout: () => 1,
        clearTimeout() {},
        alerts: [],
        toasts: [],
        state: { view: options.view || "robot" },
        currentUser: options.loggedIn === false ? null : { id: "user-123" },
        canUseCloud: () => Boolean(ctx.currentUser),
        supabaseClient: {
            from(table) {
                assert.equal(table, "robot_live_status");
                return {
                    select() {
                        return {
                            eq() {
                                return {
                                    async maybeSingle() {
                                        if (queryError) return { data: null, error: queryError };
                                        return { data: currentRow, error: null };
                                    }
                                };
                            }
                        };
                    },
                    update(payload) {
                        updates.push(payload);
                        return {
                            eq() {
                                return {
                                    select() {
                                        return {
                                            async single() {
                                                currentRow = {
                                                    ...(currentRow || {}),
                                                    ...payload
                                                };
                                                return { data: currentRow, error: null };
                                            }
                                        };
                                    }
                                };
                            }
                        };
                    },
                    upsert(payload) {
                        upserts.push(payload);
                        return {
                            select() {
                                return {
                                    async single() {
                                        currentRow = payload;
                                        return { data: currentRow, error: null };
                                    }
                                };
                            }
                        };
                    }
                };
            }
        }
    };

    vm.createContext(ctx);
    vm.runInContext(source, ctx);
    ctx.window.RobotLiveMonitor.init();
    return {
        ctx,
        node,
        updates,
        upserts,
        setConfirm(v) { confirmResult = v; },
        setRow(r) { currentRow = r; },
        setError(e) { queryError = e; },
        monitor: ctx.window.RobotLiveMonitor
    };
}

(async () => {
    // 1. HTML & SQL structural guardrails
    const robotStart = html.indexOf('<section class="view" id="view-robot">');
    const robotLivePos = html.indexOf('id="robotLivePanel"', robotStart);
    const robotAccPos = html.indexOf('id="robotLiveAccKpis"', robotStart);
    const robotEquityPos = html.indexOf('id="robotEquityCanvas"', robotStart);
    const robotTradesPos = html.indexOf('id="robotTradesBox"', robotStart);
    const robotCfgPos = html.indexOf('id="fRobotFile"', robotStart);
    assert.ok(
        robotStart > 0 &&
        robotLivePos > robotStart &&
        robotAccPos > robotLivePos &&
        robotEquityPos > robotAccPos &&
        robotTradesPos > robotEquityPos &&
        robotCfgPos > robotTradesPos,
        "Monitor ao vivo, estatísticas/curva e últimos trades devem aparecer antes da Importação manual no final de #view-robot"
    );
    assert.match(html, /diario-pro-plus\.css\?v=20261124-poi-v8/);
    assert.match(html, /diario-robot-live\.js\?v=20261201-poi-v8-ob/);
    assert.match(html, /diario-core\.js\?v=20261201-poi-v8-ob/);
    assert.match(html, /26002801/);
    assert.ok(html.indexOf("diario-robot-live.js") < html.indexOf("diario-core.js"),
        "diario-robot-live.js precisa carregar antes de diario-core.js");

    assert.match(sql, /enable row level security/i);
    assert.match(sql, /force row level security/i);
    assert.match(sql, /revoke all on public\.robot_live_status from anon/i);
    assert.match(sql, /auth\.uid\(\)/i);

    // 2. Unauthenticated state disables emergency controls and shows no fake numbers
    const guest = boot({ loggedIn: false });
    assert.equal(guest.node("btnRobotLivePause").disabled, true);
    assert.equal(guest.node("btnRobotLiveFlatten").disabled, true);
    assert.equal(guest.node("robotLiveKpis").innerHTML, "");
    assert.equal(guest.node("robotLiveAccBlock").hidden, true);
    assert.equal(guest.node("robotLiveAccKpis").innerHTML, "");
    assert.equal(guest.node("robotLiveBadge").textContent, "Sem login");

    // 3. Missing table surfaces SQL hint cleanly
    const missingTbl = boot({ queryError: { code: "42P01", message: 'relation "robot_live_status" does not exist' } });
    await missingTbl.monitor.refresh();
    assert.equal(missingTbl.node("robotLiveBadge").textContent, "Erro de leitura");
    assert.match(missingTbl.node("robotLiveAlert").textContent, /supabase-robot-live\.sql/);

    // 4. Real POI V8 telemetry rendering & XSS escaping
    const freshIso = new Date(Date.now() - 5000).toISOString();
    const live = boot({
        initialRow: {
            telemetry_updated_at: freshIso,
            telemetry: {
                engine: "poi_deterministico_v8",
                robot_name: "SMC POI Deterministico V8",
                generated_at_utc: freshIso,
                session_date: "2026-11-24",
                symbol: "WINZ26<img src=x>",
                magic: 26002801,
                v8: {
                    setup_name: "V8_BC75_NL_AV2",
                    lunch_blocked: true,
                    lunch_window: "12:00-15:00",
                    target_rr: 4.0,
                    barrier_opp: true,
                    barrier_opp_r: 2.0,
                    avwap_dir_rule: false,
                    avwap_tf: "M5",
                    avwap_days: 5,
                    order_mode: "Limite 1:1",
                    risk_per_trade_brl: 100.0,
                    max_contracts: 5,
                    warmup_ready: true,
                    emergency_paused: false,
                    operating_state: "OPERACIONAL · MONITORANDO",
                    ctx_buy: { a: true, a_min: 12, b: false, b_min: -1, c: false, d: true, d_min: 4 },
                    ctx_sell: { a: false, a_min: -1, b: true, b_min: 20, c: false, d: false, d_min: -1 },
                    avwap: { tf: "M5", buy_count: 1, nearest_buy: 166100, sell_count: 2, nearest_sell: 166900, rule_dir: "COMPRA", atr42: 145 },
                    engine_counts: { session_idx: 12, blocks: 18, levels: 9, captures: 3, pois_today: 7 },
                    armed_zones_count: 1,
                    armed_detail: "COMPRA 50%:166250 SL:166020 <img src=x>",
                    last_gate_log: "REPROVADO: BARREIRA AVWAP",
                    last_signal_info: "COMPRA 166250 SL:166020 TP:167170 1c"
                },
                mt5: {
                    connected: true,
                    mode: "DEMO",
                    magic: 26002801,
                    has_position: false,
                    has_pending: false,
                    daily_closed_pl: -96.0,
                    floating_pl: 0.0,
                    daily_total_pl: -96.0,
                    daily_trades_count: 1,
                    daily_consec_losses: 1,
                    risk_status: "SISTEMA OPERACIONAL (OK)",
                    balance: 9904.0,
                    equity: 9904.0,
                    accumulated: {
                        magic: 26002801,
                        trades: 20,
                        wins: 8,
                        losses: 12,
                        bes: 0,
                        net_pl: 479.0,
                        fees: 200.0,
                        winrate: 40.0,
                        profit_factor: 1.45,
                        profit_factor_infinite: false,
                        expectancy_brl: 23.95,
                        max_dd_brl: 310.0,
                        r_trades: 20,
                        total_r: 0.61,
                        expectancy_r: 0.03,
                        max_dd_r: 5.33,
                        first_close_ts: 1794000000,
                        last_close_ts: 1794300000
                    }
                },
                daily_stats: {
                    pois_formed_today: 7,
                    signals_executed: 1,
                    rejections: {
                        gate_v8: { total: 3, reasons: { v8_avwap_barrier: 2, v8_lunch_block: 1 } },
                        risco: { total: 2, reasons: { veto_daily_loss: 1, blocked_by_emergency_pause: 1 } }
                    },
                    recent_events: [
                        { time_brt: "14:20:01", kind: "rejection", category: "gate_v8", reason: "v8_avwap_barrier", detail: "REPROVADO: BARREIRA AVWAP" }
                    ]
                }
            },
            control: { paused: false, flatten_seq: 2 },
            control_ack: { paused: false, last_flatten_seq: 2 }
        }
    });
    await live.monitor.refresh();
    assert.equal(live.node("robotLiveBadge").textContent, "Ao vivo · MT5");
    assert.doesNotMatch(live.node("robotLiveStateRows").innerHTML, /<img/);
    assert.match(live.node("robotLiveStateRows").innerHTML, /&lt;img src=x&gt;/);
    assert.match(live.node("robotLiveStateRows").innerHTML, /A:12m · B:- · C:- · D:4m/);
    assert.match(live.node("robotLiveKpis").innerHTML, /-R\$ 96,00/);
    assert.match(live.node("robotLiveKpis").innerHTML, /4\.0R/);
    assert.match(live.node("robotLiveRejections").innerHTML, /Gate V8: barreira AVWAP oposta no caminho/);
    assert.match(live.node("robotLiveRejections").innerHTML, /EA: limite de perda diária atingido/);
    assert.doesNotMatch(live.node("robotLiveRejections").innerHTML, /Modelo GRU/);
    assert.equal(live.node("robotLiveAccBlock").hidden, false);
    assert.match(live.node("robotLiveAccMeta").textContent, /Magic 26002801/);
    assert.match(live.node("robotLiveAccKpis").innerHTML, /R\$ 479,00/);
    assert.match(live.node("robotLiveAccKpis").innerHTML, /taxas: R\$ 200,00/);
    assert.match(live.node("robotLiveAccKpis").innerHTML, /40\.0%/);
    assert.match(live.node("robotLiveAccKpis").innerHTML, /8W \/ 12L \/ 0BE/);
    assert.match(live.node("robotLiveAccKpis").innerHTML, /1\.45/);
    assert.match(live.node("robotLiveAccKpis").innerHTML, /-5\.33R/);
    assert.match(live.node("robotLiveAccKpis").innerHTML, /\+0\.61R/);

    // 4b. Infinite profit factor renders ∞ when gross_loss == 0 and gross_win > 0
    live.setRow({
        telemetry_updated_at: freshIso,
        telemetry: {
            engine: "poi_deterministico_v8",
            generated_at_utc: freshIso,
            symbol: "WINZ26",
            magic: 26002801,
            v8: { emergency_paused: false, warmup_ready: true },
            mt5: {
                connected: true,
                accumulated: {
                    magic: 26002801,
                    trades: 2,
                    wins: 2,
                    losses: 0,
                    bes: 0,
                    net_pl: 150.0,
                    fees: 4.0,
                    winrate: 100.0,
                    profit_factor: null,
                    profit_factor_infinite: true,
                    expectancy_brl: 75.0,
                    max_dd_brl: 0.0,
                    r_trades: 0
                }
            },
            daily_stats: { rejections: { gate_v8: { total: 0 }, risco: { total: 0 } } }
        },
        control: { paused: false, flatten_seq: 2 },
        control_ack: { paused: false, last_flatten_seq: 2 }
    });
    await live.monitor.refresh();
    assert.match(live.node("robotLiveAccKpis").innerHTML, />∞</);
    assert.match(live.node("robotLiveAccKpis").innerHTML, /100\.0%/);

    // 5. Partial update on Pause preserves existing telemetry column and toggles button
    await live.monitor.togglePause();
    assert.equal(live.updates.length, 1);
    assert.equal(live.updates[0].control.paused, true);
    assert.equal(live.updates[0].control.flatten_seq, 2);
    assert.equal(Object.hasOwn(live.updates[0], "telemetry"), false, "Comando web nunca sobrescreve telemetria do MT5");
    assert.equal(live.node("btnRobotLivePause").textContent, "Retomar entradas");

    // 6. Flatten cancels when confirmation rejected, and increments flatten_seq when confirmed
    live.setConfirm(false);
    await live.monitor.triggerFlatten();
    assert.equal(live.updates.length, 1);
    live.setConfirm(true);
    await live.monitor.triggerFlatten();
    assert.equal(live.updates.length, 2);
    assert.equal(live.updates[1].control.flatten_seq, 3);
    assert.equal(live.updates[1].control.paused, true);

    // 7. Stale telemetry (> 50s) triggers warning state
    const staleIso = new Date(Date.now() - 120000).toISOString();
    live.setRow({
        telemetry_updated_at: staleIso,
        telemetry: {
            engine: "poi_deterministico_v8",
            generated_at_utc: staleIso,
            symbol: "WINZ26",
            v8: { emergency_paused: false },
            mt5: { connected: true },
            daily_stats: { rejections: { gate_v8: { total: 0 }, risco: { total: 0 } } }
        },
        control: { paused: false, flatten_seq: 3 },
        control_ack: { paused: false, last_flatten_seq: 3 }
    });
    await live.monitor.refresh();
    assert.equal(live.node("robotLiveBadge").textContent, "Desatualizado / Offline");

    // 8. D1 Volatility Target Modulation telemetry rendering
    live.setRow({
        telemetry_updated_at: freshIso,
        telemetry: {
            engine: "poi_deterministico_v8",
            generated_at_utc: freshIso,
            symbol: "WINZ26",
            magic: 26002801,
            v8: {
                setup_name: "V8_BC75_AV2",
                lunch_blocked: false,
                lunch_window: "12:00-15:00",
                target_rr: 3.0,
                base_target_rr: 4.0,
                avg_daily_range_pts: 2150,
                vol_mod_enabled: true,
                vol_mod_days: 20,
                barrier_opp: true,
                barrier_opp_r: 2.0,
                avwap_dir_rule: false,
                avwap_tf: "M5",
                avwap_days: 5,
                order_mode: "Limite 1:1",
                risk_per_trade_brl: 100.0,
                max_contracts: 5,
                warmup_ready: true,
                emergency_paused: false,
                operating_state: "OPERACIONAL · MONITORANDO",
                ctx_buy: { a: false, a_min: -1, b: false, b_min: -1, c: false, d: false, d_min: -1 },
                ctx_sell: { a: false, a_min: -1, b: false, b_min: -1, c: false, d: false, d_min: -1 },
                avwap: { tf: "M5", buy_count: 1, nearest_buy: 166100, sell_count: 1, nearest_sell: 166900, rule_dir: "COMPRA", atr42: 145 },
                engine_counts: { session_idx: 20, blocks: 10, levels: 8, captures: 2, pois_today: 1 },
                armed_zones_count: 0,
                armed_detail: "Nenhum POI 50% armado",
                last_gate_log: "Aguardando...",
                last_signal_info: "-"
            },
            mt5: { connected: true, mode: "DEMO", magic: 26002801 },
            daily_stats: { rejections: { gate_v8: { total: 0 }, risco: { total: 0 } } }
        },
        control: { paused: false, flatten_seq: 3 },
        control_ack: { paused: false, last_flatten_seq: 3 }
    });
    await live.monitor.refresh();
    assert.match(live.node("robotLiveKpis").innerHTML, /3\.0R/);
    assert.match(live.node("robotLiveKpis").innerHTML, /Rng20d: 2150pts/);
    assert.match(live.node("robotLiveStateRows").innerHTML, /Modulação D1/);
    assert.match(live.node("robotLiveStateRows").innerHTML, /Alvo 3\.0R \(base 4\.0R · Rng20d: 2150 pts\)/);

    // 9. Contexto A/B/C/D & Abertura Gap breakdown in diario-core.js renderRobot()
    function bootCore(trades) {
        const coreSrc = fs.readFileSync(__dirname + "/diario-core.js", "utf8");
        const initAt = coreSrc.indexOf("\nBacktests.init();");
        assert.ok(initAt > 0, "Marcador Backtests.init() não encontrado em diario-core.js");
        const coreNodes = new Map();
        const getEl = (id) => {
            if (!coreNodes.has(id)) {
                coreNodes.set(id, {
                    id,
                    value: "",
                    innerHTML: "",
                    textContent: "",
                    hidden: false,
                    style: {},
                    dataset: {},
                    parentElement: { clientWidth: 800 },
                    querySelectorAll: () => [],
                    addEventListener() {},
                    getContext: null
                });
            }
            return coreNodes.get(id);
        };
        const coreCtx = vm.createContext({
            console,
            Date,
            Math,
            Number,
            String,
            Boolean,
            Object,
            Array,
            JSON,
            RegExp,
            Set,
            Map,
            clearTimeout() {},
            requestAnimationFrame() {},
            document: { getElementById: getEl, querySelectorAll: () => [], createElement: () => ({ click() {} }) },
            window: {},
            localStorage: { getItem: () => null, setItem() {} }
        });
        vm.runInContext(`${coreSrc.slice(0, initAt)}\ndrawCapitalCurve = () => {};\nthis.api = { state, renderRobot };`, coreCtx);
        coreCtx.api.state.robot = { magic: 26002801, symbol: "" };
        coreCtx.api.state.trades = trades;
        coreCtx.api.renderRobot();
        return { html: getEl("robotKpis").innerHTML, summary: getEl("robotSummary").textContent };
    }

    const realCase = bootCore([
        {
            id: "robo-26002801-2601624729",
            date: "2026-11-25T09:04:00-03:00",
            closeDate: "2026-11-25T09:04:29-03:00",
            symbol: "WINZ26",
            side: "long",
            setupName: "V8_BC75_AV2",
            context: "",
            notes: "Ticket 2601624729 | comment: POI_V8_ABG_20261125_M",
            source: "robo_smc",
            magic: 26002801,
            pnl: -60
        },
        {
            id: "robo-26002801-2603095145",
            date: "2026-11-26T09:04:00-03:00",
            closeDate: "2026-11-26T09:04:01-03:00",
            symbol: "WINZ26",
            side: "short",
            setupName: "ABERTURA_GAP_EXTREMO",
            context: "GAP+2065_D1P85%_M1#1",
            notes: "Ticket 2603095145 | comment: POI_V8_ABG_20261126_M",
            source: "robo_smc",
            magic: 26002801,
            pnl: -60
        },
        {
            id: "robo-26002801-2603807558",
            date: "2026-11-26T12:18:26-03:00",
            closeDate: "2026-11-26T12:22:37-03:00",
            symbol: "WINZ26",
            side: "short",
            setupName: "V8_BC75_AV2",
            context: "A:27 B:0 C:0 D:0",
            source: "robo_smc",
            magic: 26002801,
            pnl: -87
        },
        {
            id: "robo-26002801-2603823497",
            date: "2026-11-26T12:25:12-03:00",
            closeDate: "2026-11-26T12:39:18-03:00",
            symbol: "WINZ26",
            side: "short",
            setupName: "V8_BC75_AV2",
            context: "A:27 B:0 C:0 D:0",
            source: "robo_smc",
            magic: 26002801,
            pnl: -55
        },
        {
            id: "robo-26002801-2604161366",
            date: "2026-11-26T15:31:23-03:00",
            closeDate: "2026-11-26T15:58:05-03:00",
            symbol: "WINZ26",
            side: "long",
            setupName: "V8_BC75_AV2",
            context: "A:0 B:0 C:0 D:2",
            source: "robo_smc",
            magic: 26002801,
            pnl: 248
        }
    ]);
    assert.match(realCase.html, /Contexto A \(Liq\)<\/div>\s*<div class="value">-R\$\s142,00<\/div>\s*<div class="meta">2 trades · 0\.0% \(0W\/2L\)<\/div>/);
    assert.doesNotMatch(realCase.html, /Contexto B \(M15\)/);
    assert.doesNotMatch(realCase.html, /Contexto C \(H1\)/);
    assert.match(realCase.html, /Contexto D \(AVWAP\)<\/div>\s*<div class="value">R\$\s248,00<\/div>\s*<div class="meta">1 trade · 100\.0% \(1W\/0L\)<\/div>/);
    assert.match(realCase.html, /Abertura Gap<\/div>\s*<div class="value">-R\$\s120,00<\/div>\s*<div class="meta">2 trades · 0\.0% \(0W\/2L\)<\/div>/);

    const multiCase = bootCore([
        { id: "m1", date: "2026-11-26T10:00:00-03:00", symbol: "WINZ26", setupName: "V8_BC75_AV2", context: "A:5 B:0 C:1 D:2", source: "robo_smc", magic: 26002801, pnl: 100 },
        { id: "m2", date: "2026-11-26T11:00:00-03:00", symbol: "WINZ26", setupName: "V8_BC75_AV2", context: "A:12m · B:- · C:ON · D:0m", source: "robo_smc", magic: 26002801, pnl: 50 },
        { id: "m3", date: "2026-11-26T12:00:00-03:00", symbol: "WINZ26", setupName: "V8_BC75_AV2", context: "A+D", source: "robo_smc", magic: 26002801, pnl: 40 }
    ]);
    assert.match(multiCase.html, /Contexto A \(Liq\)<\/div>\s*<div class="value">R\$\s190,00<\/div>\s*<div class="meta">3 trades · 100\.0% \(3W\/0L\)<\/div>/);
    assert.doesNotMatch(multiCase.html, /Contexto B \(M15\)/);
    assert.match(multiCase.html, /Contexto C \(H1\)<\/div>\s*<div class="value">R\$\s150,00<\/div>\s*<div class="meta">2 trades · 100\.0% \(2W\/0L\)<\/div>/);
    assert.match(multiCase.html, /Contexto D \(AVWAP\)<\/div>\s*<div class="value">R\$\s140,00<\/div>\s*<div class="meta">2 trades · 100\.0% \(2W\/0L\)<\/div>/);
    assert.doesNotMatch(multiCase.html, /Abertura Gap/);
    assert.doesNotMatch(multiCase.html, /OB M5 Linear \(Ridge\)/);

    // 10. OB M5 Linear (Ridge) live telemetry, XSS escape, veto labels & KPI breakdown
    const obLive = boot({
        initialRow: {
            telemetry_updated_at: freshIso,
            telemetry: {
                engine: "poi_deterministico_v8",
                robot_name: "SMC POI Deterministico V8",
                generated_at_utc: freshIso,
                session_date: "2026-12-01",
                symbol: "WINZ26",
                magic: 26002801,
                v8: {
                    setup_name: "V8_BC75_AV2",
                    target_rr: 4.0,
                    base_target_rr: 4.0,
                    avg_daily_range_pts: 3500,
                    vol_mod_enabled: true,
                    vol_mod_days: 20,
                    warmup_ready: true,
                    emergency_paused: false,
                    operating_state: "OPERACIONAL · MONITORANDO",
                    ob_m5: {
                        enabled: true,
                        model: "OB_M5_RIDGE_SPEED17<svg onload=alert(1)>",
                        weights: "PROD_2021_2026",
                        warmup_ready: true,
                        risk_reward: 2.0,
                        active_obs: 14,
                        broken_buy_today: 2,
                        broken_sell_today: 1,
                        sess_vwap: 179125,
                        last_score: -0.0812,
                        threshold: -0.1503,
                        approved: 1,
                        veto_vwap: 2,
                        veto_ridge: 3,
                        last_decision: "APROVADO BUY #9 <img src=x>"
                    }
                },
                mt5: { connected: true, mode: "DEMO", magic: 26002801 },
                daily_stats: {
                    rejections: {
                        gate_v8: { total: 5, reasons: { ob_veto_vwap: 2, ob_veto_ridge: 3 } },
                        risco: { total: 0, reasons: {} }
                    },
                    recent_events: [
                        { time_brt: "10:15:00", kind: "signal_dispatched", category: "ob_m5_ridge", reason: "ob_ok", detail: "" },
                        { time_brt: "10:12:00", kind: "rejection", category: "ob_m5_ridge", reason: "ob_veto_ridge", detail: "" }
                    ]
                }
            },
            control: { paused: false, flatten_seq: 0 },
            control_ack: { paused: false, last_flatten_seq: 0 }
        }
    });
    await obLive.monitor.refresh();
    const obStateHtml = obLive.node("robotLiveStateRows").innerHTML;
    assert.match(obStateHtml, /OB M5 Linear/);
    assert.match(obStateHtml, /OB_M5_RIDGE_SPEED17&lt;svg onload=alert\(1\)&gt;/);
    assert.doesNotMatch(obStateHtml, /<svg/);
    assert.match(obStateHtml, /OBs:14 · Liq:2B\/1S · VWAP:179125 · Sc:-0\.0812 \(-0\.150\) · Ok:1 V:2\/3/);
    assert.match(obLive.node("robotLiveRejections").innerHTML, /OB M5: veto Estágio 1 \(VWAP Dia\)/);
    assert.match(obLive.node("robotLiveRejections").innerHTML, /OB M5: veto Estágio 2 \(Score Ridge\)/);
    assert.match(obLive.node("robotLiveEvents").innerHTML, /VETO · OB M5 Ridge/);
    assert.match(obLive.node("robotLiveEvents").innerHTML, /OB M5 Linear: ordem enviada/);

    const obCoreCase = bootCore([
        {
            id: "robo-26002801-9001",
            date: "2026-12-01T10:00:00-03:00",
            closeDate: "2026-12-01T10:15:00-03:00",
            symbol: "WINZ26",
            side: "long",
            setupName: "OB_M5_RIDGE_SPEED17",
            context: "OBM5_IN_VW0.42_SC+0.015",
            notes: "Ticket 9001 | comment: POI_V8_OBS17_12_M",
            source: "robo_smc",
            magic: 26002801,
            pnl: 240
        },
        {
            id: "robo-26002801-9002",
            date: "2026-12-01T11:00:00-03:00",
            closeDate: "2026-12-01T11:10:00-03:00",
            symbol: "WINZ26",
            side: "short",
            setupName: "OB_M5_RIDGE_M5ONLY",
            context: "OBM5_SW_VW-0.50_SC-0.110",
            notes: "Ticket 9002 | comment: POI_V8_OBM5_19_M",
            source: "robo_smc",
            magic: 26002801,
            pnl: -120
        },
        {
            id: "robo-26002801-9003",
            date: "2026-12-01T12:00:00-03:00",
            closeDate: "2026-12-01T12:20:00-03:00",
            symbol: "WINZ26",
            side: "long",
            setupName: "V8_BC75_AV2",
            context: "",
            notes: "Ticket 9003 | comment: POI_V8_OBS17_25_M",
            source: "robo_smc",
            magic: 26002801,
            pnl: 180
        },
        {
            id: "robo-26002801-9004",
            date: "2026-12-01T14:00:00-03:00",
            closeDate: "2026-12-01T14:12:00-03:00",
            symbol: "WINZ26",
            side: "long",
            setupName: "V8_BC75_AV2",
            context: "A:15m B:0 C:0 D:0",
            source: "robo_smc",
            magic: 26002801,
            pnl: 300
        }
    ]);
    assert.match(obCoreCase.html, /OB M5 Linear \(Ridge\)<\/div>\s*<div class="value">R\$\s300,00<\/div>\s*<div class="meta">3 trades · 66\.7% \(2W\/1L\)<\/div>/);
    assert.match(obCoreCase.html, /Contexto A \(Liq\)<\/div>\s*<div class="value">R\$\s300,00<\/div>\s*<div class="meta">1 trade · 100\.0% \(1W\/0L\)<\/div>/);
    assert.doesNotMatch(obCoreCase.html, /Contexto B \(M15\)/);
    assert.doesNotMatch(obCoreCase.html, /Abertura Gap/);

    console.log("PASS: POI Determinístico V8 robot live HTML placement, SQL RLS, guest/missing-table/stale states, real V8 telemetry, D1 target modulation, OB M5 Linear Ridge telemetry & KPIs, XSS escape, pause & confirmed flatten controls.");
})().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
